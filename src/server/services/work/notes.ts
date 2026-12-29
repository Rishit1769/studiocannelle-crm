import { z } from "zod";
import { assertVisibleClient, audit, notFound, stale, visibleClient, type Actor, type WorkDb } from "./common";

const noteBody = z.string().trim().min(1).max(10000);
export const createNoteSchema = z.strictObject({ body: noteBody, clientId: z.string().min(1).max(191).nullable() });
export const updateNoteSchema = z.strictObject({ body: noteBody, expectedVersion: z.number().int().nonnegative() });
const include = { author: { select: { name: true } }, client: { select: { id: true, brandName: true } } };

export async function listNotes(db: WorkDb, clientId?: string, page = 1) {
  const where = { deletedAt: null, AND: [visibleClient], ...(clientId ? { clientId } : {}) };
  const [notes, total] = await Promise.all([
    db.generalNote.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50, skip: (page - 1) * 50 }),
    db.generalNote.count({ where }),
  ]);
  return { notes, total };
}

export async function createNote(db: WorkDb, actor: Actor, input: z.infer<typeof createNoteSchema>) {
  return db.$transaction(async (tx: WorkDb) => {
    if (input.clientId) {
      await tx.$queryRaw`SELECT id FROM Client WHERE id = ${input.clientId} FOR UPDATE`;
      await assertVisibleClient(tx, input.clientId);
    }
    const note = await tx.generalNote.create({ data: { ...input, authorId: actor.userId }, include });
    await audit(tx, actor.userId, "GeneralNote", note.id, "note.created", { clientId: input.clientId });
    return note;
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
