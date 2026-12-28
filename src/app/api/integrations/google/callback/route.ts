import { errorResponse } from "@/server/api/router";
import { requireRequestAdmin } from "@/server/permissions";
import { completeConsent, googleConfig, requireGoogle } from "@/server/services/integrations/oauth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const query = new URL(request.url).searchParams;
    const back = (status: string) =>
      new Response(null, { status: 302, headers: { Location: `/settings/integrations?status=${status}`, "Cache-Control": "no-store" } });
    const code = query.get("code");
    if (!code) return back("cancelled");
    await completeConsent(prisma, requireGoogle(googleConfig()), { userId: session.userId }, code, query.get("state") ?? "");
    return back("connected");
  } catch (error) {
    return errorResponse(error);
  }
}
