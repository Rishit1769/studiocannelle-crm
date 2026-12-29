import { jsonNoStore } from "@/server/auth/http";
import { isSameOriginRequest } from "@/server/auth/origin";
import { requireRequestAdmin } from "@/server/permissions";
import { listCallAudios, saveCallAudio, CallAudioError } from "@/server/services/call-audio";
import { handleCallsError } from "../calls/_http";
import { resolveAttachmentStorage } from "@/server/storage";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const clientId = new URL(request.url).searchParams.get("clientId") ?? "";
    if (!clientId) throw new CallAudioError(400, "INVALID_INPUT", "A client id is required.");
    return jsonNoStore(await listCallAudios(prisma, { userId: session.userId }, clientId));
  } catch (error) {
    return handleCallsError(error);
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return jsonNoStore({ error: "Request origin not allowed.", code: "ORIGIN_NOT_ALLOWED" }, { status: 403 });
  }
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const form = await request.formData();
    const clientId = form.get("clientId");
    const callLogId = form.get("callLogId");
    const duration = form.get("durationSeconds");
    const file = form.get("audio");
    if (typeof clientId !== "string" || !clientId) throw new CallAudioError(400, "INVALID_INPUT", "A client id is required.");
    if (!file || typeof file === "string" || typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== "function") {
      throw new CallAudioError(400, "INVALID_INPUT", "An audio recording is required.");
    }
    const upload = file as { size?: number; arrayBuffer(): Promise<ArrayBuffer> };
    if (typeof upload.size === "number" && upload.size > 60 * 1024 * 1024) {
      throw new CallAudioError(413, "FILE_TOO_LARGE", "Recordings are limited to 60 MiB.");
    }
    const bytes = new Uint8Array(await upload.arrayBuffer());
    const storage = await resolveAttachmentStorage();
    const audio = await saveCallAudio(
      prisma,
      { userId: session.userId },
      {
        clientId,
        callLogId: typeof callLogId === "string" && callLogId ? callLogId : null,
        durationSeconds: typeof duration === "string" && duration ? Number(duration) : null,
        bytes,
      },
      storage,
    );
    return jsonNoStore(audio, { status: 201 });
  } catch (error) {
    return handleCallsError(error);
  }
}
