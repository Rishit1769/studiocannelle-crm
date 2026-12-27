import { jsonNoStore } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { listServices } from "@/server/services/clients";
import { handleClientsError } from "../_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { prisma } = await requireRequestAdmin(request);
    const services = await listServices(prisma);
    return jsonNoStore({ services });
  } catch (error) {
    return handleClientsError(error);
  }
}
