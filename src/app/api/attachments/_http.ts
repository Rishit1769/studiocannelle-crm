import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { jsonNoStore } from "@/server/auth/http";
import { PermissionError } from "@/server/permissions";
import { AttachmentServiceError } from "@/server/services/attachments";
import { StorageUnavailableError } from "@/server/storage/r2";

export function handleAttachmentsError(error: unknown): NextResponse {
  if (error instanceof PermissionError) {
    return jsonNoStore(
      {
        error: error.message,
        code: error.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
      },
      { status: error.status },
    );
  }
  if (error instanceof AttachmentServiceError) {
    return jsonNoStore(
      { error: error.message, code: error.code, ...(error.details ?? {}) },
      { status: error.status },
    );
  }
  if (error instanceof StorageUnavailableError) {
    return jsonNoStore(
      { error: "Private attachment storage is not available.", code: "STORAGE_UNAVAILABLE" },
      { status: 503 },
    );
  }
  if (error instanceof ZodError) {
    return jsonNoStore(
      {
        error: "Validation failed.",
        code: "INVALID_INPUT",
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }
  return jsonNoStore(
    { error: "Unable to complete the request.", code: "INTERNAL_ERROR" },
    { status: 500 },
  );
}

export function parseAttachmentRouteId(raw: string): string {
  const value = raw.trim();
  if (!value || value.length > 191) {
    throw new AttachmentServiceError(400, "INVALID_INPUT", "Invalid identifier.");
  }
  return value;
}

/**
 * Read a request body with a hard byte ceiling before multipart parsing so an
 * oversized upload cannot be buffered in full. Declared Content-Length is
 * rejected first when present; streamed/chunked bodies are counted as chunks
 * arrive and cancelled as soon as the ceiling is crossed.
 */
export async function readLimitedBody(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const declaredBytes = Number(declared);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new AttachmentServiceError(413, "PAYLOAD_TOO_LARGE", "Upload request is too large.");
    }
  }
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AttachmentServiceError(413, "PAYLOAD_TOO_LARGE", "Upload request is too large.");
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader already released/cancelled.
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
