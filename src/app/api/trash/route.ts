import { jsonNoStore } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { listTrash } from "@/server/services/trash";
import { listTrashQuerySchema } from "@/lib/validation/trash";
import { handleTrashError } from "./_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const url = new URL(request.url);
    const queryParams: Record<string, string> = {};
    for (const [key, value] of url.searchParams.entries()) {
      queryParams[key] = value;
    }
    const query = listTrashQuerySchema.parse(queryParams);
    const result = await listTrash(prisma, { userId: session.userId }, query);
    return jsonNoStore(result);
  } catch (error) {
    return handleTrashError(error);
  }
}
