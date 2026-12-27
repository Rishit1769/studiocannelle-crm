import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { importCommitSchema } from "@/lib/validation/clients";
import { commitClientImport } from "@/server/services/clients/import";
import { handleClientsError, readJsonBody } from "../../_http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const rejected = rejectUnsafeMutation(request);
  if (rejected) return rejected;
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const body = await readJsonBody(request);
    const input = importCommitSchema.parse(body);
    const result = await commitClientImport(prisma, { userId: session.userId }, input);
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}
