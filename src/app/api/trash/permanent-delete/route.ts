import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { permanentlyDeleteRecord } from "@/server/services/trash";
import { permanentDeleteSchema } from "@/lib/validation/trash";
import { resolveAttachmentStorage } from "@/server/storage";
import { notifyTrashInvalidation } from "@/server/realtime/notify";
import { handleTrashError, readJsonBody } from "../_http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = permanentDeleteSchema.parse(body);
    const storage =
      input.entityType === "Attachment" ? await resolveAttachmentStorage() : undefined;
    const result = await permanentlyDeleteRecord(
      prisma,
      { userId: session.userId },
      input,
      storage ? { storage } : {},
    );
    await notifyTrashInvalidation(result.entityType);
    return jsonNoStore(result);
  } catch (error) {
    return handleTrashError(error);
  }
}
