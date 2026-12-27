import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import {
  getSettingsView,
  updateWorkspaceSettings,
  updateWorkspaceSettingsSchema,
} from "@/server/services/workspace";
import { handleWorkspaceError, readJsonBody } from "./_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const result = await getSettingsView(prisma, { userId: session.userId });
    return jsonNoStore(result);
  } catch (error) {
    return handleWorkspaceError(error);
  }
}

export async function PATCH(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = updateWorkspaceSettingsSchema.parse(body);
    const result = await updateWorkspaceSettings(prisma, { userId: session.userId }, input);
    return jsonNoStore(result);
  } catch (error) {
    return handleWorkspaceError(error);
  }
}
