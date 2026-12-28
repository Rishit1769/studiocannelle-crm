/**
 * Node/self-hosted local-disk adapter for the private attachment store.
 *
 * Drop-in equivalent of the R2 adapter used when the app runs on a plain Node
 * server (no Cloudflare R2 binding). Objects live under a private directory
 * outside the web root and are only ever served through authorized routes.
 */
import { createReadStream } from "node:fs";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AttachmentStorage } from "./r2";

function resolveKeyPath(rootDir: string, key: string): string {
  const safeKey = key.replace(/^\/+/, "");
  const target = path.resolve(rootDir, safeKey);
  const root = path.resolve(rootDir);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("Invalid attachment storage key");
  }
  return target;
}

function nodeStreamToWeb(body: NodeJS.ReadableStream): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      body.on("data", (chunk: Buffer | string) => {
        const bytes =
          typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk);
        controller.enqueue(bytes);
      });
      body.on("end", () => controller.close());
      body.on("error", (error) => controller.error(error));
    },
  });
}

export function createLocalAttachmentStorage(rootDir: string): AttachmentStorage {
  return {
    async put(key, bytes) {
      const target = resolveKeyPath(rootDir, key);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes, { mode: 0o600 });
    },
    async get(key) {
      const target = resolveKeyPath(rootDir, key);
      try {
        const info = await stat(target);
        if (!info.isFile()) return null;
        return {
          stream: nodeStreamToWeb(createReadStream(target)),
          size: info.size,
        };
      } catch {
        return null;
      }
    },
    async delete(key) {
      const target = resolveKeyPath(rootDir, key);
      try {
        await unlink(target);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") throw error;
      }
    },
  };
}
