import { dispatch } from "@/server/api/router";
import { allRoutes } from "@/server/api/routes";

export const dynamic = "force-dynamic";

async function handle(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return dispatch(allRoutes, request, (await context.params).path);
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
