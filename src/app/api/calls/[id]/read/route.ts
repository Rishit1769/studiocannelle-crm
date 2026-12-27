import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { markCallNoteRead, markCallNoteUnread } from "@/server/services/calls";
import { notifyCallInvalidation } from "@/server/realtime/notify";
import { handleCallsError, parseRouteId } from "../../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const noteId = parseRouteId(id);
    const result = await markCallNoteRead(prisma, { userId: session.userId }, noteId);
    await notifyCallInvalidation("read.changed");
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const noteId = parseRouteId(id);
    const result = await markCallNoteUnread(prisma, { userId: session.userId }, noteId);
    await notifyCallInvalidation("read.changed");
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}
