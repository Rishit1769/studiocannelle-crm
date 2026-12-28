import { jsonNoStore } from "@/server/auth/http";
import { isSameOriginRequest } from "@/server/auth/origin";
import { requireRequestAdmin } from "@/server/permissions";
import { errorResponse } from "@/server/api/router";
import { MAX_ATTACHMENT_REQUEST_BYTES } from "@/server/services/attachments/validation";
import { WorkError } from "@/server/services/work/common";
import { FILE_PARENTS, uploadWorkFile } from "@/server/services/work/files";
import { resolveAttachmentStorage } from "@/server/storage";
import { readLimitedBody } from "../attachments/_http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return jsonNoStore({ error: "Request origin not allowed." }, { status: 403 });
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const storage = await resolveAttachmentStorage();
    const contentType = request.headers.get("content-type") ?? "";
    let form: FormData;
    try {
      const bytes = await readLimitedBody(request, MAX_ATTACHMENT_REQUEST_BYTES);
      form = await new Response(bytes as unknown as BodyInit, { headers: { "content-type": contentType } }).formData();
    } catch {
      throw new WorkError(400, "INVALID_INPUT", "Invalid or oversized upload.");
    }
    const parent = FILE_PARENTS.find((key) => typeof form.get(key) === "string");
    const file = form.get("file");
    if (!parent || !file || typeof file === "string") throw new WorkError(400, "INVALID_INPUT", "A file and target are required.");
    const result = await uploadWorkFile(
      prisma,
      { userId: session.userId },
      {
        parent,
        parentId: String(form.get(parent)),
        filename: file.name,
        mimeType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      },
      storage,
    );
    return jsonNoStore(result, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
