import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { updateTimezoneSchema, updateUserTimezone } from "@/server/services/workspace";
import { handleWorkspaceError, readJsonBody } from "../_http";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = updateTimezoneSchema.parse(body);
    const result = await updateUserTimezone(prisma, { userId: session.userId }, input);
    return jsonNoStore(result);
  } catch (error) {
    return handleWorkspaceError(error);
  }
}
