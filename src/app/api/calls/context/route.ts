import { jsonNoStore } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";
import { getCallContext } from "@/server/services/calls";
import { callContextQuerySchema } from "@/lib/validation/calls";
import { handleCallsError, queryParamsToObject } from "../_http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const url = new URL(request.url);
    const query = callContextQuerySchema.parse(queryParamsToObject(url));
    const result = await getCallContext(prisma, { userId: session.userId }, query.clientId);
    return jsonNoStore(result);
  } catch (error) {
    return handleCallsError(error);
  }
}
