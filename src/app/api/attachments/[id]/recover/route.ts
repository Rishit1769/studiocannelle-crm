import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { recoverPendingAttachment } from "@/server/services/attachments";
import { resolveAttachmentStorage } from "@/server/storage";
import { handleAttachmentsError, parseAttachmentRouteId } from "../../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const attachmentId = parseAttachmentRouteId(id);
    const storage = await resolveAttachmentStorage();
    const result = await recoverPendingAttachment(
      prisma,
      { userId: session.userId },
      { attachmentId },
      storage,
    );
    return jsonNoStore(result);
  } catch (error) {
    return handleAttachmentsError(error);
  }
}
