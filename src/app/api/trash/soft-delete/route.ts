import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { softDeleteRecord } from "@/server/services/trash";
import { notifyTrashInvalidation } from "@/server/realtime/notify";
import { trashTargetSchema } from "@/lib/validation/trash";
import { handleTrashError, readJsonBody } from "../_http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = trashTargetSchema.parse(body);
    const result = await softDeleteRecord(prisma, { userId: session.userId }, input);
    await notifyTrashInvalidation(result.entityType);
    return jsonNoStore(result);
  } catch (error) {
    return handleTrashError(error);
  }
}
