import { getCloudflareContext } from "@opennextjs/cloudflare";
import {
  StorageUnavailableError,
  asR2BucketLike,
  createR2AttachmentStorage,
  type AttachmentStorage,
} from "./r2";
import { createLocalAttachmentStorage } from "./local";

export {
  StorageUnavailableError,
  createR2AttachmentStorage,
  type AttachmentStorage,
  type AttachmentStorageObject,
  type R2BucketLike,
  type R2BucketObjectLike,
} from "./r2";

export const ATTACHMENTS_BINDING = "ATTACHMENTS";

/**
 * Resolve the private attachment bucket from the Cloudflare/OpenNext runtime
 * environment. There is deliberately no local-filesystem or public-URL
 * fallback: if the binding is missing or unavailable the request fails safely
 * with `503 STORAGE_UNAVAILABLE` instead of writing metadata that points at
 * unreachable or publicly exposed storage.
 */
export async function resolveAttachmentStorage(): Promise<AttachmentStorage> {
  let env: Record<string, unknown> | undefined;
  try {
    const context = await getCloudflareContext({ async: true });
    env = (context as unknown as { env?: Record<string, unknown> } | undefined)?.env;
  } catch {
    // Not running inside a Cloudflare/OpenNext context (self-hosted Node).
  }

  const bucket = asR2BucketLike(env?.[ATTACHMENTS_BINDING]);
  if (bucket) {
    return createR2AttachmentStorage(bucket);
  }

  // Self-hosted Node fallback: private local-disk storage directory, only
  // enabled when explicitly configured. Never a public URL or web-root path.
  const localDir = process.env.LOCAL_ATTACHMENT_STORAGE_DIR?.trim();
  if (localDir) {
    return createLocalAttachmentStorage(localDir);
  }

  throw new StorageUnavailableError();
}
