import { jsonNoStore } from "@/server/auth/http";
import { isSameOriginRequest } from "@/server/auth/origin";
import { requireRequestAdmin } from "@/server/permissions";
import {
  AttachmentServiceError,
  listClientAttachments,
  uploadAttachment,
} from "@/server/services/attachments";
import {
  MAX_ATTACHMENT_REQUEST_BYTES,
  attachmentListQuerySchema,
} from "@/server/services/attachments/validation";
import { resolveAttachmentStorage } from "@/server/storage";
import { MAX_ATTACHMENT_BYTES } from "@/components/files/constants";
import { handleAttachmentsError, readLimitedBody } from "./_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const url = new URL(request.url);
    const query = attachmentListQuerySchema.parse({
      clientId: url.searchParams.get("clientId") ?? "",
    });
    const result = await listClientAttachments(
      prisma,
      { userId: session.userId },
      { clientId: query.clientId },
    );
    return jsonNoStore(result);
  } catch (error) {
    return handleAttachmentsError(error);
  }
}

export async function POST(request: Request) {
  // Multipart uploads cannot use the JSON-only mutation guard; require a
  // same-origin Origin (and safe Sec-Fetch-Site) header instead.
  if (!isSameOriginRequest(request)) {
    return jsonNoStore(
      { error: "Request origin not allowed.", code: "ORIGIN_NOT_ALLOWED" },
      { status: 403 },
    );
  }
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const rawContentType = request.headers.get("content-type") ?? "";
    const mediaType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (mediaType !== "multipart/form-data") {
      return jsonNoStore(
        { error: "Unsupported request.", code: "UNSUPPORTED_MEDIA_TYPE" },
        { status: 415 },
      );
    }

    // Fail before any metadata write if private object storage is missing.
    const storage = await resolveAttachmentStorage();

    const bodyBytes = await readLimitedBody(request, MAX_ATTACHMENT_REQUEST_BYTES);
    let form: FormData;
    try {
      // Preserve the raw Content-Type header so the multipart boundary keeps
      // its exact case (boundaries are case-sensitive); only the media type
      // was compared case-insensitively above.
      form = await new Response(bodyBytes as unknown as BodyInit, {
        headers: { "content-type": rawContentType },
      }).formData();
    } catch {
      throw new AttachmentServiceError(400, "INVALID_INPUT", "Invalid multipart upload.");
    }

    const clientId = form.get("clientId");
    const file = form.get("file");
    if (typeof clientId !== "string") {
      throw new AttachmentServiceError(400, "INVALID_INPUT", "A client id is required.");
    }
    if (
      !file ||
      typeof file === "string" ||
      typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== "function"
    ) {
      throw new AttachmentServiceError(400, "INVALID_INPUT", "A file is required.");
    }
    const upload = file as {
      name?: unknown;
      type?: unknown;
      size?: unknown;
      arrayBuffer(): Promise<ArrayBuffer>;
    };
    if (typeof upload.size === "number" && upload.size > MAX_ATTACHMENT_BYTES) {
      throw new AttachmentServiceError(413, "FILE_TOO_LARGE", "Attachments are limited to 10 MiB.");
    }

    const bytes = new Uint8Array(await upload.arrayBuffer());
    const result = await uploadAttachment(
      prisma,
      { userId: session.userId },
      {
        clientId,
        filename: upload.name,
        mimeType: upload.type,
        bytes,
      },
      storage,
    );
    return jsonNoStore(result, { status: 201 });
  } catch (error) {
    return handleAttachmentsError(error);
  }
}
