import { beforeEach, describe, expect, it, vi } from "vitest";

const cloud = vi.hoisted(() => ({ context: null as unknown }));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => {
    if (!cloud.context) throw new Error("Not running in a Cloudflare context");
    return cloud.context;
  },
}));

import {
  StorageUnavailableError,
  createR2AttachmentStorage,
  resolveAttachmentStorage,
  type R2BucketLike,
} from "@/server/storage";

type Stored = { bytes: Uint8Array; contentType?: string };

function makeFakeBucket() {
  const objects = new Map<string, Stored>();
  const calls: Array<{ op: string; key: string }> = [];
  const bucket: R2BucketLike = {
    async put(key, value, options) {
      calls.push({ op: "put", key });
      const bytes =
        value instanceof Uint8Array
          ? value
          : ArrayBuffer.isView(value)
            ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
            : new Uint8Array(await new Response(value).arrayBuffer());
      objects.set(key, { bytes, contentType: options?.httpMetadata?.contentType });
      return undefined;
    },
    async get(key) {
      calls.push({ op: "get", key });
      const stored = objects.get(key);
      if (!stored) return null;
      return {
        size: stored.bytes.byteLength,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(stored.bytes);
            controller.close();
          },
        }),
      };
    },
    async delete(key) {
      calls.push({ op: "delete", key: String(key) });
      objects.delete(String(key));
    },
  };
  return { bucket, objects, calls };
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return bytes;
}

describe("attachment R2 storage adapter and resolver", () => {
  beforeEach(() => {
    cloud.context = null;
  });

  it("resolves only the ATTACHMENTS R2 binding and fails safely when unavailable", async () => {
    await expect(resolveAttachmentStorage()).rejects.toBeInstanceOf(StorageUnavailableError);
    await expect(resolveAttachmentStorage()).rejects.toMatchObject({
      code: "STORAGE_UNAVAILABLE",
    });

    cloud.context = { env: {} };
    await expect(resolveAttachmentStorage()).rejects.toBeInstanceOf(StorageUnavailableError);

    cloud.context = { env: { ATTACHMENTS: { not: "a bucket" } } };
    await expect(resolveAttachmentStorage()).rejects.toBeInstanceOf(StorageUnavailableError);

    // No local filesystem or public URL fallback: only a usable binding works.
    const fake = makeFakeBucket();
    cloud.context = { env: { ATTACHMENTS: fake.bucket } };
    const storage = await resolveAttachmentStorage();
    expect(typeof storage.put).toBe("function");
  });

  it("puts objects privately with content type metadata, streams gets and deletes idempotently", async () => {
    const fake = makeFakeBucket();
    const storage = createR2AttachmentStorage(fake.bucket);
    const key = "attachments/deadbeef";
    const bytes = new TextEncoder().encode("%PDF-1.7 test");

    await storage.put(key, bytes, { contentType: "application/pdf" });
    expect(fake.calls).toEqual([{ op: "put", key }]);
    expect(fake.objects.get(key)?.contentType).toBe("application/pdf");
    expect(Array.from(fake.objects.get(key)?.bytes ?? [])).toEqual(Array.from(bytes));

    const object = await storage.get(key);
    expect(object?.size).toBe(bytes.byteLength);
    expect(Array.from(await readStream(object!.stream))).toEqual(Array.from(bytes));
    await expect(storage.get("attachments/missing")).resolves.toBeNull();

    await storage.delete(key);
    await storage.delete(key);
    expect(fake.objects.has(key)).toBe(false);
    expect(fake.calls.filter((call) => call.op === "delete")).toHaveLength(2);
  });

  it("propagates storage failures so callers can keep durable pending intent", async () => {
    const failing = {
      get: async () => {
        throw new Error("simulated get failure");
      },
      put: async () => {
        throw new Error("simulated put failure");
      },
      delete: async () => {
        throw new Error("simulated delete failure");
      },
    };
    const storage = createR2AttachmentStorage(failing);
    await expect(
      storage.put("attachments/x", new Uint8Array([1]), { contentType: "text/plain" }),
    ).rejects.toThrow(/simulated put failure/);
    await expect(storage.get("attachments/x")).rejects.toThrow(/simulated get failure/);
    await expect(storage.delete("attachments/x")).rejects.toThrow(/simulated delete failure/);
  });
});
