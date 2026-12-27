import { jsonNoStore } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { listActiveMembers } from "@/server/services/clients";
import { handleClientsError } from "../_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { prisma } = await requireRequestAdmin(request);
    const result = await listActiveMembers(prisma);
    return jsonNoStore(result);
  } catch (error) {
    return handleClientsError(error);
  }
}
