import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { deleteSavedViewSchema, updateSavedViewSchema } from "@/lib/validation/clients";
import {
  deleteSavedView,
  updateSavedView,
} from "@/server/services/clients/saved-views";
import { handleClientsError, parseRouteId, readJsonBody } from "../../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const viewId = parseRouteId(id);
    const body = await readJsonBody(request);
    const input = updateSavedViewSchema.parse(body);
    const result = await updateSavedView(
      prisma,
      { userId: session.userId },
      viewId,
      input,
    );
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const viewId = parseRouteId(id);
    const body = await readJsonBody(request);
    const input = deleteSavedViewSchema.parse(body);
    const result = await deleteSavedView(
      prisma,
      { userId: session.userId },
      viewId,
      input,
    );
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}
