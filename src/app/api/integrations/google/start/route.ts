import { errorResponse } from "@/server/api/router";
import { requireRequestAdmin } from "@/server/permissions";
import { consentUrl, googleConfig, PROVIDERS, requireGoogle, type Provider } from "@/server/services/integrations/oauth";
import { WorkError } from "@/server/services/work/common";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session } = await requireRequestAdmin(request);
    const provider = new URL(request.url).searchParams.get("provider") ?? "";
    if (!(provider in PROVIDERS)) throw new WorkError(400, "INVALID_INPUT", "Unknown provider.");
    const url = await consentUrl(requireGoogle(googleConfig()), session.userId, provider as Provider);
    return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
