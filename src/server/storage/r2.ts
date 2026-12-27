/**
 * Narrow typed adapter over the private Cloudflare R2 binding used for client
 * attachments. The application never receives or constructs a public URL:
 * every read and write goes through an authorization-checked route/service and
 * the bucket itself stays private.
 */

export type AttachmentStorageObject = {
  stream: ReadableStream<Uint8Array>;
  size?: number;
};

export type AttachmentStorage = {
  put(key: string, bytes: Uint8Array, options: { contentType: string }): Promise<void>;
  get(key: string): Promise<AttachmentStorageObject | null>;
  delete(key: string): Promise<void>;
};

export type R2BucketObjectLike = {
  size?: number;
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
};

export type R2BucketLike = {
  get(key: string): Promise<R2BucketObjectLike | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array>,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(key: string | string[]): Promise<void>;
};

export class StorageUnavailableError extends Error {
  readonly code = "STORAGE_UNAVAILABLE";
  constructor(message = "Private attachment storage is not configured.") {
    super(message);
    this.name = "StorageUnavailableError";
  }
}

function isR2BucketLike(value: unknown): value is R2BucketLike {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<R2BucketLike>;
  return (
    typeof candidate.get === "function" &&
    typeof candidate.put === "function" &&
    typeof candidate.delete === "function"
  );
}

function bytesToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

export function createR2AttachmentStorage(bucket: R2BucketLike): AttachmentStorage {
  return {
    async put(key, bytes, options) {
      await bucket.put(key, bytes, {
        httpMetadata: { contentType: options.contentType },
      });
    },
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      if (object.body) {
        return { stream: object.body, size: object.size };
      }
      if (typeof object.arrayBuffer === "function") {
        const bytes = new Uint8Array(await object.arrayBuffer());
        return { stream: bytesToStream(bytes), size: object.size ?? bytes.byteLength };
      }
      return null;
    },
    async delete(key) {
      // R2 delete is idempotent for a missing key, which makes purge retries
      // safe after an ambiguous failure or a completed object deletion.
      await bucket.delete(key);
    },
  };
}

/** Exported for the runtime resolver; not for browser or route code. */
export function asR2BucketLike(value: unknown): R2BucketLike | null {
  return isR2BucketLike(value) ? value : null;
}
