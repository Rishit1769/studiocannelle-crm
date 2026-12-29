import { randomBytes } from "node:crypto";
import type { AuthDb } from "@/server/auth/session";
import { PermissionError } from "@/server/permissions";
import type { AttachmentStorage } from "@/server/storage/r2";

export const MAX_CALL_AUDIO_BYTES = 60 * 1024 * 1024;
export const CALL_AUDIO_MIME = "audio/mpeg";

export class CallAudioError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "CallAudioError";
    this.status = status;
    this.code = code;
  }
}

type AudioRow = {
  id: string;
  clientId: string;
  callLogId: string | null;
  recordedAt: Date;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  recordedBy: { id: string; name: string } | null;
};

function toItem(row: AudioRow) {
  return {
    id: row.id,
    clientId: row.clientId,
    callLogId: row.callLogId,
    recordedAt: row.recordedAt.toISOString(),
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    durationSeconds: row.durationSeconds,
    recordedBy: row.recordedBy,
    url: `/api/call-audio/${row.id}`,
  };
}

async function assertActor(db: AuthDb, actor: { userId: string }) {
  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { state: true, role: true } });
  if (!user) throw new PermissionError("Authentication required.", 401);
  if (user.state !== "ACTIVE" || user.role !== "ADMIN") throw new PermissionError("Access denied.", 403);
}

export async function listCallAudios(db: AuthDb, actor: { userId: string }, clientId: string) {
  await assertActor(db, actor);
  const client = await db.client.findFirst({ where: { id: clientId, deletedAt: null }, select: { id: true } });
  if (!client) throw new CallAudioError(404, "NOT_FOUND", "Client not found.");
  const rows = await db.callAudio.findMany({
    where: { clientId },
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    include: { recordedBy: { select: { id: true, name: true } } },
  });
  return { items: rows.map(toItem) };
}

export async function saveCallAudio(
  db: AuthDb,
  actor: { userId: string },
  input: { clientId: string; callLogId?: string | null; durationSeconds?: number | null; bytes: Uint8Array },
  storage: AttachmentStorage,
  now = new Date(),
) {
  await assertActor(db, actor);
  if (input.bytes.length === 0) throw new CallAudioError(400, "EMPTY_AUDIO", "The recording is empty.");
  if (input.bytes.length > MAX_CALL_AUDIO_BYTES) throw new CallAudioError(413, "FILE_TOO_LARGE", "Recordings are limited to 60 MiB.");
  const client = await db.client.findFirst({ where: { id: input.clientId, deletedAt: null }, select: { id: true, brandName: true } });
  if (!client) throw new CallAudioError(404, "NOT_FOUND", "Client not found.");
  if (input.callLogId) {
    const note = await db.callLog.findFirst({ where: { id: input.callLogId, clientId: input.clientId, deletedAt: null }, select: { id: true } });
    if (!note) throw new CallAudioError(404, "NOT_FOUND", "Call note not found for this client.");
  }

  const mp3 = await convertToMp3(input.bytes);
  const storageKey = `call-audio/${randomBytes(32).toString("hex")}.mp3`;
  await storage.put(storageKey, mp3, { contentType: CALL_AUDIO_MIME });
  try {
    const audio = await db.callAudio.create({
      data: {
        clientId: input.clientId,
        callLogId: input.callLogId ?? null,
        recordedById: actor.userId,
        recordedAt: now,
        storageKey,
        mimeType: CALL_AUDIO_MIME,
        sizeBytes: mp3.length,
        durationSeconds: input.durationSeconds && Number.isFinite(input.durationSeconds) ? Math.max(0, Math.round(input.durationSeconds)) : null,
      },
      include: { recordedBy: { select: { id: true, name: true } } },
    });
    await db.activityLog.create({
      data: {
        actorId: actor.userId,
        entityType: "CallAudio",
        entityId: audio.id,
        action: "call_audio.recorded",
        metadata: { clientId: input.clientId, callLogId: input.callLogId ?? null, sizeBytes: mp3.length },
      },
    });
    return toItem(audio);
  } catch (error) {
    await storage.delete(storageKey).catch(() => undefined);
    throw error;
  }
}

export async function downloadCallAudio(
  db: AuthDb,
  actor: { userId: string },
  audioId: string,
  storage: AttachmentStorage,
) {
  await assertActor(db, actor);
  const audio = await db.callAudio.findFirst({
    where: { id: audioId, client: { deletedAt: null } },
  });
  if (!audio) throw new CallAudioError(404, "NOT_FOUND", "Recording not found.");
  const object = await storage.get(audio.storageKey);
  if (!object) throw new CallAudioError(404, "NOT_FOUND", "Recording not found.");
  return {
    stream: object.stream,
    sizeBytes: audio.sizeBytes,
    contentType: CALL_AUDIO_MIME,
    filename: `call-recording-${audio.id}.mp3`,
  };
}

async function convertToMp3(input: Uint8Array): Promise<Uint8Array> {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
      "-vn", "-acodec", "libmp3lame", "-q:a", "4", "-f", "mp3", "pipe:1",
    ]);
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", () => reject(new CallAudioError(503, "AUDIO_CONVERSION_UNAVAILABLE", "Audio conversion is unavailable on this server.")));
    child.on("close", (code) => {
      if (code === 0 && chunks.length > 0) resolve(new Uint8Array(Buffer.concat(chunks)));
      else reject(new CallAudioError(400, "INVALID_AUDIO", `Could not convert recording to MP3.${errors.length ? " Check the recording format." : ""}`));
    });
    child.stdin.end(Buffer.from(input));
  });
}
