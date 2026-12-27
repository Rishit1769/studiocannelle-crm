import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { deleteContact, updateContact } from "@/server/services/clients";
import { contactDeleteSchema, contactUpdateSchema } from "@/lib/validation/clients";
import { handleClientsError, parseRouteId, readJsonBody } from "../../../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string; contactId: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id, contactId: rawContactId } = await context.params;
    const clientId = parseRouteId(id);
    const contactId = parseRouteId(rawContactId);
    const body = await readJsonBody(request);
    const input = contactUpdateSchema.parse(body);
    const result = await updateContact(prisma, { userId: session.userId }, clientId, contactId, input);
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
    const { id, contactId: rawContactId } = await context.params;
    const clientId = parseRouteId(id);
    const contactId = parseRouteId(rawContactId);
    const body = await readJsonBody(request);
    const input = contactDeleteSchema.parse(body);
    const result = await deleteContact(prisma, { userId: session.userId }, clientId, contactId, input);
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}
