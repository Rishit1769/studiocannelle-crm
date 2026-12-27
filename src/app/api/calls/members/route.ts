import { jsonNoStore } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { listCallMembers } from "@/server/services/calls";
import { handleCallsError } from "../_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const result = await listCallMembers(prisma, { userId: session.userId });
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}
