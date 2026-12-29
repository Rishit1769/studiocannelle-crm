import { z } from "zod";
import { assertActiveMembers, assertVisibleClient, audit, notFound, stale, visibleClient, type Actor, type WorkDb } from "./common";
import { notify } from "./notifications";

const noteBody = z.string().trim().min(1).max(10000);
export const createNoteSchema = z.strictObject({
  body: noteBody,
  clientId: z.string().min(1).max(191).nullable(),
  mentionUserIds: z.array(z.string().trim().min(1).max(191)).max(50).default([]),
  mentionAll: z.boolean().default(false),
});
export const updateNoteSchema = z.strictObject({ body: noteBody, expectedVersion: z.number().int().nonnegative() });
const include = { author: { select: { name: true } }, client: { select: { id: true, brandName: true } }, mentions: { include: { user: { select: { id: true, name: true } } } } };

export async function listNotes(db: WorkDb, clientId?: string, page = 1) {
  const where = { deletedAt: null, AND: [visibleClient], ...(clientId ? { clientId } : {}) };
  const [notes, total] = await Promise.all([
    db.generalNote.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50, skip: (page - 1) * 50 }),
    db.generalNote.count({ where }),
  ]);
  return { notes, total };
}

export async function createNote(db: WorkDb, actor: Actor, input: z.input<typeof createNoteSchema>) {
  return db.$transaction(async (tx: WorkDb) => {
    if (input.clientId) {
      await tx.$queryRaw`SELECT id FROM Client WHERE id = ${input.clientId} FOR UPDATE`;
      await assertVisibleClient(tx, input.clientId);
    }
    const mentionUserIds = input.mentionUserIds ?? [];
    const mentionAll = input.mentionAll ?? false;
    const noteData = { body: input.body, clientId: input.clientId };
    const note = await tx.generalNote.create({ data: { ...noteData, authorId: actor.userId }, include });
    await audit(tx, actor.userId, "GeneralNote", note.id, "note.created", { clientId: input.clientId, mentionAll });
    let recipients: string[] = [...new Set(mentionUserIds)];
    if (mentionAll) {
      const users = await tx.user.findMany({ where: { state: "ACTIVE" }, select: { id: true } });
      recipients = users.map((user: { id: string }) => user.id);
    } else if (recipients.length) {
      await assertActiveMembers(tx, recipients);
    }
    recipients = recipients.filter((userId) => userId !== actor.userId);
    if (recipients.length) {
      await tx.noteMention.createMany({
        data: recipients.map((userId) => ({ noteId: note.id, userId })),
        skipDuplicates: true,
      });
      await notify(tx, {
        recipientIds: recipients,
        type: "mention",
        title: mentionAll ? "You were tagged in a general note (@all)" : "You were tagged in a general note",
        href: input.clientId ? `/clients/${input.clientId}?tab=notes` : "/notes",
        key: `note-mention:${note.id}`,
      });
    }
    return tx.generalNote.findUnique({ where: { id: note.id }, include });
  });
}

export async function updateNote(db: WorkDb, actor: Actor, id: string, input: z.infer<typeof updateNoteSchema>) {
  return db.$transaction(async (tx: WorkDb) => {
    const note = await tx.generalNote.findFirst({ where: { id, deletedAt: null, AND: [visibleClient] } });
    if (!note) throw notFound("Note");
    if (note.clientId) {
      await tx.$queryRaw`SELECT id FROM Client WHERE id = ${note.clientId} FOR UPDATE`;
      await assertVisibleClient(tx, note.clientId);
    }
    const result = await tx.generalNote.updateMany({ where: { id, deletedAt: null, version: input.expectedVersion }, data: { body: input.body, version: { increment: 1 } } });
    if (!result.count) throw stale();
    await audit(tx, actor.userId, "GeneralNote", id, "note.updated", { clientId: note.clientId });
    return tx.generalNote.findUnique({ where: { id }, include });
  });
}
