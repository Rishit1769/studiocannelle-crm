import { jsonNoStore } from "@/server/auth/http";
import { errorResponse } from "@/server/api/router";
import { requireRequestAdmin } from "@/server/permissions";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireRequestAdmin(request);
    return jsonNoStore({ error: "External Google integration is disabled.", code: "NOT_AVAILABLE" }, { status: 404 });
  } catch (error) {
    return errorResponse(error);
  }
}
