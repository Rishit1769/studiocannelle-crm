import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { getClientDetail, updateClient } from "@/server/services/clients";
import { updateClientSchema } from "@/lib/validation/clients";
import { handleClientsError, parseRouteId, readJsonBody } from "../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  try {
    const { prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const clientId = parseRouteId(id);
    const result = await getClientDetail(prisma, clientId);
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const clientId = parseRouteId(id);
    const body = await readJsonBody(request);
    const input = updateClientSchema.parse(body);
    const result = await updateClient(prisma, { userId: session.userId }, clientId, input);
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}
