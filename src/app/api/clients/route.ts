import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { createClient, listClients } from "@/server/services/clients";
import { createClientSchema, listClientsQuerySchema } from "@/lib/validation/clients";
import { handleClientsError, readJsonBody } from "./_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const url = new URL(request.url);
    const queryParams: Record<string, string> = {};
    for (const [key, value] of url.searchParams.entries()) {
      queryParams[key] = value;
    }
    const query = listClientsQuerySchema.parse(queryParams);
    const result = await listClients(prisma, { userId: session.userId }, query);
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}

export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = createClientSchema.parse(body);
    const result = await createClient(prisma, { userId: session.userId }, input);
    return jsonNoStore(result, { status: 201 });
  } catch (error) {
    return handleClientsError(error);
  }
}
