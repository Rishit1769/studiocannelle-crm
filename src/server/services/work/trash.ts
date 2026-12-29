import { verifyPassword } from "@/server/auth/password";
import { consumeRateLimit } from "@/server/auth/rate-limit";
import { isWithinTrashRetention, PERMANENT_DELETE_RATE_LIMIT, PERMANENT_DELETE_RATE_LIMIT_SCOPE, trashRestorableUntil } from "@/lib/validation/trash";
import type { AttachmentStorage } from "@/server/storage/r2";
import { getGeneral } from "@/server/services/workspace/general";
import { audit, notFound, stale, WorkError, type Actor, type WorkDb } from "./common";

export const WORK_TRASH_TYPES = ["Task", "Event", "Proposal", "Project", "GeneralNote"] as const;
export type WorkTrashType = (typeof WORK_TRASH_TYPES)[number];

const MODELS = { Task: "task", Event: "event", Proposal: "proposal", Project: "project", GeneralNote: "generalNote" } as const;
const FILE_KEYS = { Task: "taskId", Proposal: "proposalId", Project: "projectId" } as const;

const labelOf = (type: WorkTrashType, row: { title?: string; name?: string; number?: number; client?: { brandName: string } | null }) =>
  type === "Proposal" ? `${row.client?.brandName ?? "Client"} proposal v${row.number}` : (row.title ?? row.name ?? type);

export async function listWorkTrash(db: WorkDb, now = new Date()) {
  const { trashRetentionDays: days } = await getGeneral(db);
  const items = [];
  for (const type of WORK_TRASH_TYPES) {
    const rows = await db[MODELS[type]].findMany({
      where: { deletedAt: { not: null } },
      ...(type === "Proposal" ? { include: { client: { select: { brandName: true } } } } : {}),
      orderBy: { deletedAt: "desc" },
      take: 200,
    });
    for (const row of rows) {
      items.push({
        entityType: type,
        id: row.id as string,
        label: labelOf(type, row),
        version: row.version as number,
        deletedAt: row.deletedAt as Date,
        restorableUntil: trashRestorableUntil(row.deletedAt, days),
        restorable: isWithinTrashRetention(row.deletedAt, now, days),
      });
    }
  }
  return { items: items.sort((a, b) => b.deletedAt.getTime() - a.deletedAt.getTime()) };
}

export async function softDeleteWork(db: WorkDb, actor: Actor, type: WorkTrashType, id: string, expectedVersion: number) {
  await db.$transaction(async (tx: WorkDb) => {
    const result = await tx[MODELS[type]].updateMany({
      where: { id, deletedAt: null, version: expectedVersion },
      data: { deletedAt: new Date(), deletedById: actor.userId, version: { increment: 1 } },
    });
    if (result.count !== 1) throw stale();
    await audit(tx, actor.userId, type, id, "trash.soft_deleted");
  });
}

export async function restoreWork(db: WorkDb, actor: Actor, type: WorkTrashType, id: string, expectedVersion: number, now = new Date()) {
  const { trashRetentionDays: days } = await getGeneral(db);
  await db.$transaction(async (tx: WorkDb) => {
    const row = await tx[MODELS[type]].findUnique({ where: { id } });
    if (!row?.deletedAt) throw notFound();
    if (type === "GeneralNote" && row.clientId) {
      const client = await tx.client.findFirst({ where: { id: row.clientId, deletedAt: null } });
      if (!client) throw new WorkError(409, "PARENT_DELETED", "Restore the client before restoring its note.");
    }
    if (!isWithinTrashRetention(row.deletedAt, now, days)) {
      throw new WorkError(409, "EXPIRED", "The restore window has ended.");
    }
    const result = await tx[MODELS[type]].updateMany({
      where: { id, version: expectedVersion, deletedAt: { not: null } },
      data: { deletedAt: null, deletedById: null, version: { increment: 1 } },
    });
    if (result.count !== 1) throw stale();
    await audit(tx, actor.userId, type, id, "trash.restored");
  });
}

/**
 * Irreversible. Requires the signed-in user's password. Private files are
 * removed first; if storage fails, the record stays in Trash for a retry.
 */
export async function purgeWork(
  db: WorkDb,
  actor: Actor,
  input: { type: WorkTrashType; id: string; expectedVersion: number; password: string },
  storage: () => Promise<AttachmentStorage>,
) {
  const rate = await consumeRateLimit(db, {
    ...PERMANENT_DELETE_RATE_LIMIT,
    scope: PERMANENT_DELETE_RATE_LIMIT_SCOPE,
    identifier: actor.userId,
    now: new Date(),
  });
  if (!rate.allowed) throw new WorkError(429, "RATE_LIMITED", "Too many permanent deletion attempts. Try again later.");
  const user = await db.user.findUnique({ where: { id: actor.userId } });
  if (!user?.passwordHash || input.password.length > 256 || !(await verifyPassword(input.password, user.passwordHash))) {
    throw new WorkError(403, "INVALID_PASSWORD", "Password verification failed.");
  }
  const { type, id, expectedVersion } = input;
  const row = await db[MODELS[type]].findUnique({ where: { id } });
  if (!row?.deletedAt) throw notFound();
  if (row.version !== expectedVersion) throw stale();

  if (type !== "Event" && type !== "GeneralNote") {
    const where = { [FILE_KEYS[type]]: id };
    const files = await db.workFile.findMany({ where });
    if (files.length) {
      const store = await storage();
      for (const file of files) {
        await store.delete(file.storageKey);
        await db.workFile.delete({ where: { id: file.id } });
      }
    }
  }
  await db.$transaction(async (tx: WorkDb) => {
    const result = await tx[MODELS[type]].deleteMany({ where: { id, version: expectedVersion, deletedAt: { not: null } } });
    if (result.count !== 1) throw stale();
    await audit(tx, actor.userId, type, id, "trash.permanently_deleted");
  });
}
