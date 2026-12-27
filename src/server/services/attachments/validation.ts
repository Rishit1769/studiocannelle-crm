import { z } from "zod";
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  ATTACHMENT_MIME_EXTENSIONS,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_FILENAME_LENGTH,
  isAllowedAttachmentMimeType,
  type AllowedAttachmentMimeType,
} from "@/components/files/constants";

/**
 * Extra room allowed for multipart boundaries and the small non-file form
 * fields. The binary file itself is still capped at MAX_ATTACHMENT_BYTES.
 */
export const MAX_ATTACHMENT_REQUEST_BYTES = MAX_ATTACHMENT_BYTES + 128 * 1024;

export const attachmentListQuerySchema = z
  .object({
    clientId: z.string().trim().min(1).max(191),
  })
  .strict();

export const attachmentIdSchema = z.string().trim().min(1).max(191);

export type AttachmentValidationFailure = {
  ok: false;
  status: number;
  code: string;
  message: string;
};

export type ValidatedAttachmentUpload = {
  ok: true;
  name: string;
  mimeType: AllowedAttachmentMimeType;
  sizeBytes: number;
};

function failure(status: number, code: string, message: string): AttachmentValidationFailure {
  return { ok: false, status, code, message };
}

/**
 * Validate and normalize a display filename. Rejects path separators, CR/LF
 * and other control characters, quotes/backslashes and unreasonable lengths so
 * the value is safe for storage and for Content-Disposition headers. The
 * original bytes are never used as a path or object key.
 */
export function validateAttachmentFilename(
  raw: unknown,
): { ok: true; name: string } | AttachmentValidationFailure {
  if (typeof raw !== "string") {
    return failure(400, "INVALID_FILENAME", "A filename is required.");
  }
  const name = raw.normalize("NFC").trim();
  if (!name) {
    return failure(400, "INVALID_FILENAME", "A filename is required.");
  }
  if (name.length > MAX_ATTACHMENT_FILENAME_LENGTH) {
    return failure(
      400,
      "INVALID_FILENAME",
      `Filenames are limited to ${MAX_ATTACHMENT_FILENAME_LENGTH} characters.`,
    );
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    return failure(400, "INVALID_FILENAME", "Filename contains control characters.");
  }
  if (/[\\/"]/.test(name)) {
    return failure(400, "INVALID_FILENAME", "Filename contains unsupported characters.");
  }
  if (name === "." || name === ".." || name.endsWith(".")) {
    return failure(400, "INVALID_FILENAME", "Filename is not allowed.");
  }
  return { ok: true, name };
}

export function normalizeAttachmentMimeType(raw: unknown): AllowedAttachmentMimeType | null {
  if (typeof raw !== "string") return null;
  const value = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return isAllowedAttachmentMimeType(value) ? value : null;
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix[index]) return false;
  }
  return true;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

function hasValidSignature(mimeType: AllowedAttachmentMimeType, bytes: Uint8Array): boolean {
  switch (mimeType) {
    case "application/pdf":
      return asciiAt(bytes, 0, "%PDF-");
    case "image/png":
      return startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWithBytes(bytes, [0xff, 0xd8, 0xff]);
    case "image/webp":
      return asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WEBP");
    case "text/plain": {
      if (bytes.includes(0)) return false;
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return true;
      } catch {
        return false;
      }
    }
  }
}

function filenameExtension(name: string): string | null {
  const index = name.lastIndexOf(".");
  if (index <= 0 || index === name.length - 1) return null;
  return name.slice(index + 1).toLowerCase();
}

export function validateAttachmentUpload(input: {
  name: unknown;
  mimeType: unknown;
  bytes: Uint8Array;
}): ValidatedAttachmentUpload | AttachmentValidationFailure {
  const filename = validateAttachmentFilename(input.name);
  if (!filename.ok) return filename;

  const mimeType = normalizeAttachmentMimeType(input.mimeType);
  if (!mimeType) {
    return failure(
      415,
      "UNSUPPORTED_FILE_TYPE",
      `Only ${ALLOWED_ATTACHMENT_MIME_TYPES.join(", ")} attachments are allowed.`,
    );
  }

  const extension = filenameExtension(filename.name);
  if (extension && !ATTACHMENT_MIME_EXTENSIONS[mimeType].includes(extension)) {
    return failure(
      415,
      "FILE_TYPE_MISMATCH",
      "The filename extension does not match the declared file type.",
    );
  }

  if (input.bytes.byteLength === 0) {
    return failure(400, "EMPTY_FILE", "The file is empty.");
  }
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    return failure(413, "FILE_TOO_LARGE", "Attachments are limited to 10 MiB.");
  }
  if (!hasValidSignature(mimeType, input.bytes)) {
    return failure(
      415,
      "FILE_CONTENT_MISMATCH",
      "The file contents do not match the declared file type.",
    );
  }

  return {
    ok: true,
    name: filename.name,
    mimeType,
    sizeBytes: input.bytes.byteLength,
  };
}

/**
 * Build a hardened attachment Content-Disposition header with an ASCII
 * fallback and RFC 5987 UTF-8 filename. Control characters, CR/LF, path
 * separators and quotes are never emitted.
 */
export function buildContentDisposition(filename: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned =
    filename
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/[\\/"]/g, "_")
      .trim() || "attachment";
  const ascii =
    cleaned
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      // eslint-disable-next-line no-control-regex
      .replace(/[^\x20-\x7e]|["\\]/g, "_")
      .slice(0, 150) || "attachment";
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function safeContentTypeForDownload(mimeType: string): string | null {
  const normalized = normalizeAttachmentMimeType(mimeType);
  return normalized;
}
