import { requireRequestAdmin } from "@/server/permissions";
import { downloadCallAudio } from "@/server/services/call-audio";
import { resolveAttachmentStorage } from "@/server/storage";
import { handleCallsError } from "../../calls/_http";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const { id } = await context.params;
    const audio = await downloadCallAudio(prisma, { userId: session.userId }, id, await resolveAttachmentStorage());
    const headers = new Headers({
      "Content-Type": audio.contentType,
      "Content-Disposition": `inline; filename="${audio.filename}"`,
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    });
    if (Number.isFinite(audio.sizeBytes)) headers.set("Content-Length", String(audio.sizeBytes));
    return new Response(audio.stream, { status: 200, headers });
  } catch (error) {
    return handleCallsError(error);
  }
}
