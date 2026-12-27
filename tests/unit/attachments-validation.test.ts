import { describe, expect, it } from "vitest";
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  formatAttachmentSize,
  isAllowedAttachmentMimeType,
} from "@/components/files/constants";
import {
  MAX_ATTACHMENT_REQUEST_BYTES,
  attachmentListQuerySchema,
  buildContentDisposition,
  normalizeAttachmentMimeType,
  validateAttachmentFilename,
  validateAttachmentUpload,
} from "@/server/services/attachments/validation";
import { generateAttachmentStorageKey } from "@/server/services/attachments";

const PDF_BYTES = new TextEncoder().encode("%PDF-1.7\nsynthetic");
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WEBPmore");
const TEXT_BYTES = new TextEncoder().encode("Hello notes\n");

describe("attachment upload limits and validation", () => {
  it("documents the allowed safe MIME types and 10 MiB limit", () => {
    expect(ALLOWED_ATTACHMENT_MIME_TYPES).toEqual([
      "application/pdf",
      "image/png",
      "image/jpeg",
      "image/webp",
      "text/plain",
    ]);
    expect(MAX_ATTACHMENT_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_ATTACHMENT_REQUEST_BYTES).toBe(MAX_ATTACHMENT_BYTES + 128 * 1024);
    expect(isAllowedAttachmentMimeType("application/pdf")).toBe(true);
    expect(isAllowedAttachmentMimeType("text/html")).toBe(false);
    expect(isAllowedAttachmentMimeType("image/svg+xml")).toBe(false);
    expect(normalizeAttachmentMimeType(" Application/PDF ; charset=binary")).toBe(
      "application/pdf",
    );
    expect(normalizeAttachmentMimeType("application/javascript")).toBeNull();
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(2048)).toBe("2.0 KiB");
    expect(formatAttachmentSize(MAX_ATTACHMENT_BYTES)).toBe("10.0 MiB");
  });

  it("rejects unsafe filenames including paths, CRLF, controls and length overflow", () => {
    expect(validateAttachmentFilename("  Client Brief.pdf  ")).toEqual({
      ok: true,
      name: "Client Brief.pdf",
    });
    for (const bad of [
      "",
      "   ",
      "../secret.pdf",
      "folder/file.pdf",
      "folder\\file.pdf",
      "line\r\nbreak.pdf",
      "tab\tname.pdf",
      "quote\"name.pdf",
      "trailing.",
      ".",
      "..",
      `${"a".repeat(201)}.pdf`,
    ]) {
      const result = validateAttachmentFilename(bad);
      expect(result.ok, bad).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe(400);
        expect(result.code).toBe("INVALID_FILENAME");
      }
    }
    expect(validateAttachmentFilename(123).ok).toBe(false);
  });

  it("accepts each allowed MIME type with matching bytes and extension", () => {
    expect(
      validateAttachmentUpload({
        name: "brief.pdf",
        mimeType: "application/pdf",
        bytes: PDF_BYTES,
      }),
    ).toMatchObject({ ok: true, mimeType: "application/pdf", sizeBytes: PDF_BYTES.length });

    expect(
      validateAttachmentUpload({ name: "logo.PNG", mimeType: "image/png", bytes: PNG_BYTES }),
    ).toMatchObject({ ok: true, name: "logo.PNG", mimeType: "image/png" });

    expect(
      validateAttachmentUpload({ name: "photo.jpeg", mimeType: "image/jpeg", bytes: JPEG_BYTES }),
    ).toMatchObject({ ok: true, mimeType: "image/jpeg" });

    expect(
      validateAttachmentUpload({ name: "photo.webp", mimeType: "image/webp", bytes: WEBP_BYTES }),
    ).toMatchObject({ ok: true, mimeType: "image/webp" });

    expect(
      validateAttachmentUpload({ name: "notes.txt", mimeType: "text/plain", bytes: TEXT_BYTES }),
    ).toMatchObject({ ok: true, mimeType: "text/plain" });

    // A filename without an extension can still be validated by MIME/signature.
    expect(
      validateAttachmentUpload({ name: "brief", mimeType: "application/pdf", bytes: PDF_BYTES }),
    ).toMatchObject({ ok: true, name: "brief" });
  });

  it("rejects unsupported types, extension mismatches, bad signatures and empty/oversize bytes", () => {
    expect(
      validateAttachmentUpload({
        name: "page.html",
        mimeType: "text/html",
        bytes: new TextEncoder().encode("<script>alert(1)</script>"),
      }),
    ).toMatchObject({ ok: false, status: 415, code: "UNSUPPORTED_FILE_TYPE" });

    expect(
      validateAttachmentUpload({
        name: "brief.png",
        mimeType: "application/pdf",
        bytes: PDF_BYTES,
      }),
    ).toMatchObject({ ok: false, status: 415, code: "FILE_TYPE_MISMATCH" });

    expect(
      validateAttachmentUpload({
        name: "fake.pdf",
        mimeType: "application/pdf",
        bytes: new TextEncoder().encode("not a pdf"),
      }),
    ).toMatchObject({ ok: false, status: 415, code: "FILE_CONTENT_MISMATCH" });

    expect(
      validateAttachmentUpload({
        name: "empty.txt",
        mimeType: "text/plain",
        bytes: new Uint8Array(0),
      }),
    ).toMatchObject({ ok: false, status: 400, code: "EMPTY_FILE" });

    expect(
      validateAttachmentUpload({
        name: "binary.txt",
        mimeType: "text/plain",
        bytes: new Uint8Array([0x48, 0x00, 0x49]),
      }),
    ).toMatchObject({ ok: false, status: 415, code: "FILE_CONTENT_MISMATCH" });

    const oversize = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
    oversize.set(PDF_BYTES);
    expect(
      validateAttachmentUpload({
        name: "huge.pdf",
        mimeType: "application/pdf",
        bytes: oversize,
      }),
    ).toMatchObject({ ok: false, status: 413, code: "FILE_TOO_LARGE" });
  });

  it("builds an injection-safe Content-Disposition header with ASCII fallback and UTF-8 name", () => {
    const header = buildContentDisposition("Résumé\r\nX-Evil: 1.pdf");
    expect(header).toContain('attachment; filename="');
    expect(header).toContain("filename*=UTF-8''");
    expect(header).not.toContain("\r");
    expect(header).not.toContain("\n");
    expect(header).toContain("R%C3%A9sum%C3%A9");
    expect(buildContentDisposition('bad"name;).pdf')).toMatch(/^attachment; filename="/);
    expect(buildContentDisposition("...") ).toContain("attachment;");
  });

  it("validates client ids for list and generates unique random storage keys", () => {
    expect(attachmentListQuerySchema.parse({ clientId: " client-1 " })).toEqual({
      clientId: "client-1",
    });
    expect(attachmentListQuerySchema.safeParse({ clientId: "" }).success).toBe(false);
    expect(attachmentListQuerySchema.safeParse({}).success).toBe(false);

    const first = generateAttachmentStorageKey();
    const second = generateAttachmentStorageKey();
    expect(first).toMatch(/^attachments\/[0-9a-f]{64}$/);
    expect(second).toMatch(/^attachments\/[0-9a-f]{64}$/);
    expect(first).not.toBe(second);
  });
});
