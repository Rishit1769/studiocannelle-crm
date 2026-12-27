import { jsonNoStore } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { searchQuerySchema, searchWorkspace } from "@/server/services/workspace";
import { handleWorkspaceError } from "../settings/_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const url = new URL(request.url);
    const query = searchQuerySchema.parse({ q: url.searchParams.get("q") ?? "" });
    const result = await searchWorkspace(prisma, { userId: session.userId }, query);
    return jsonNoStore(result);
  } catch (error) {
    return handleWorkspaceError(error);
  }
}
