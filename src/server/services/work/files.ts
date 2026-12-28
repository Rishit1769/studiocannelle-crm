import { validateAttachmentUpload, buildContentDisposition } from "@/server/services/attachments/validation";
import type { AttachmentStorage } from "@/server/storage/r2";
import { audit, notFound, visibleClient, WorkError, type Actor, type WorkDb } from "./common";

export const FILE_PARENTS = ["taskId", "proposalId", "projectId"] as const;
export type FileParent = (typeof FILE_PARENTS)[number];

async function assertParentVisible(db: WorkDb, parent: FileParent, id: string) {
  const row =
    parent === "taskId"
      ? await db.task.findFirst({ where: { id, deletedAt: null, AND: [visibleClient] } })
      : await db[parent === "proposalId" ? "proposal" : "project"].findFirst({
          where: { id, deletedAt: null, client: { deletedAt: null } },
        });
  if (!row) throw notFound();
}

export async function uploadWorkFile(
  db: WorkDb,
  actor: Actor,
  input: { parent: FileParent; parentId: string; filename: unknown; mimeType: unknown; bytes: Uint8Array },
  storage: AttachmentStorage,
) {
  const checked = validateAttachmentUpload({ name: input.filename, mimeType: input.mimeType, bytes: input.bytes });
  if (!checked.ok) throw new WorkError(checked.status, checked.code, checked.message);
  await assertParentVisible(db, input.parent, input.parentId);
  const storageKey = `work/${input.parent}/${input.parentId}/${crypto.randomUUID()}`;
  await storage.put(storageKey, input.bytes, { contentType: checked.mimeType });
  try {
    const file = await db.workFile.create({
      data: {
        [input.parent]: input.parentId,
        storageKey,
        name: checked.name,
        mimeType: checked.mimeType,
        sizeBytes: input.bytes.byteLength,
        uploadedById: actor.userId,
      },
    });
    await audit(db, actor.userId, "WorkFile", file.id, "file.uploaded", { [input.parent]: input.parentId });
    return { id: file.id as string, name: file.name as string, sizeBytes: file.sizeBytes as number };
  } catch (error) {
    await storage.delete(storageKey).catch(() => {});
    throw error;
  }
}

export async function downloadWorkFile(db: WorkDb, id: string, storage: AttachmentStorage) {
  const file = await db.workFile.findUnique({ where: { id } });
  if (!file) throw notFound("File");
  const parent = FILE_PARENTS.find((key) => file[key]);
  if (!parent) throw notFound("File");
  await assertParentVisible(db, parent, file[parent]);
  const object = await storage.get(file.storageKey);
  if (!object) throw notFound("File");
  return new Response(object.stream, {
    headers: {
      "Content-Type": file.mimeType,
      "Content-Disposition": buildContentDisposition(file.name),
      "Content-Length": String(file.sizeBytes),
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    },
  });
}
