import { requireRequestAdmin } from "@/server/permissions";
import { downloadAttachment } from "@/server/services/attachments";
import { resolveAttachmentStorage } from "@/server/storage";
import { handleAttachmentsError, parseAttachmentRouteId } from "../../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const attachmentId = parseAttachmentRouteId(id);
    const storage = await resolveAttachmentStorage();
    const download = await downloadAttachment(
      prisma,
      { userId: session.userId },
      { attachmentId },
      storage,
    );

    const headers = new Headers({
      "Cache-Control": "no-store, max-age=0",
      Pragma: "no-cache",
      "Content-Type": download.contentType,
      "Content-Disposition": download.contentDisposition,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    });
    if (Number.isFinite(download.sizeBytes) && download.sizeBytes >= 0) {
      headers.set("Content-Length", String(download.sizeBytes));
    }
    return new Response(download.stream, { status: 200, headers });
  } catch (error) {
    return handleAttachmentsError(error);
  }
}
