import { jsonNoStore } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { getCallNote } from "@/server/services/calls";
import { handleCallsError, parseRouteId } from "../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const noteId = parseRouteId(id);
    const result = await getCallNote(prisma, { userId: session.userId }, noteId);
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}
