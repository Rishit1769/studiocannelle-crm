import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { createCallComment, listCallComments } from "@/server/services/calls";
import { notifyCallInvalidation } from "@/server/realtime/notify";
import { createCommentSchema, listCommentsQuerySchema } from "@/lib/validation/calls";
import { handleCallsError, parseRouteId, queryParamsToObject, readJsonBody } from "../../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const noteId = parseRouteId(id);
    const url = new URL(request.url);
    const query = listCommentsQuerySchema.parse(queryParamsToObject(url));
    const result = await listCallComments(prisma, { userId: session.userId }, noteId, query);
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}

export async function POST(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const noteId = parseRouteId(id);
    const body = await readJsonBody(request);
    const input = createCommentSchema.parse(body);
    const result = await createCallComment(prisma, { userId: session.userId }, noteId, input);
    await notifyCallInvalidation("comment.created");
    return jsonNoStore(result, { status: 201 });
  } catch (error) {
    return handleCallsError(error);
  }
}
