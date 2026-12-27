import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { createContact } from "@/server/services/clients";
import { contactCreateSchema } from "@/lib/validation/clients";
import { handleClientsError, parseRouteId, readJsonBody } from "../../_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const clientId = parseRouteId(id);
    const body = await readJsonBody(request);
    const input = contactCreateSchema.parse(body);
    const result = await createContact(prisma, { userId: session.userId }, clientId, input);
    return jsonNoStore(result, { status: 201 });
  } catch (error) {
    return handleClientsError(error);
  }
}
