import { jsonNoStore } from "@/server/auth/http";
import { requireRequestAdmin } from "@/server/permissions";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  await requireRequestAdmin(request);
  return jsonNoStore({ error: "External Google integration is disabled.", code: "NOT_AVAILABLE" }, { status: 404 });
}
