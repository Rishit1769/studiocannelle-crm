import { actorTimeZone, audit, notFound, type Actor, type WorkDb } from "./common";

export const ACTIVITY_PAGE_SIZE = 50;

/**
 * Read-only view of the audit trail. Metadata is deliberately not returned: the
 * list answers who did what to which record, and no route edits or erases it.
 */
export async function listActivity(
  db: WorkDb,
  actor: Actor,
  filters: { entityType?: string; actorId?: string; page?: number } = {},
) {
  const page = Math.max(1, Math.min(filters.page ?? 1, 10_000));
  const where = {
    ...(filters.entityType ? { entityType: filters.entityType } : {}),
    ...(filters.actorId ? { actorId: filters.actorId } : {}),
  };
  const [rows, total, types, timeZone] = await Promise.all([
    db.activityLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * ACTIVITY_PAGE_SIZE,
      take: ACTIVITY_PAGE_SIZE,
      select: { id: true, entityType: true, entityId: true, action: true, createdAt: true, actor: { select: { name: true } } },
    }),
    db.activityLog.count({ where }),
    db.activityLog.findMany({ distinct: ["entityType"], select: { entityType: true }, orderBy: { entityType: "asc" } }),
    actorTimeZone(db, actor.userId),
  ]);
  return {
    items: rows,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / ACTIVITY_PAGE_SIZE)),
    entityTypes: types.map((row: { entityType: string }) => row.entityType) as string[],
    timeZone,
  };
}

/** Delivery jobs that gave up. Payloads and recipients are not exposed. */
export async function listFailedJobs(db: WorkDb, actor: Actor) {
  const [items, pending, timeZone] = await Promise.all([
    db.job.findMany({
      where: { state: "FAILED" },
      orderBy: { updatedAt: "desc" },
      take: 100,
      select: { id: true, type: true, attempts: true, lastError: true, updatedAt: true },
    }),
    db.job.count({ where: { state: "PENDING" } }),
    actorTimeZone(db, actor.userId),
  ]);
  return { items, pending, timeZone };
}

export async function retryJob(db: WorkDb, actor: Actor, id: string, now = new Date()) {
  const result = await db.job.updateMany({
    where: { id, state: "FAILED" },
    data: { state: "PENDING", attempts: 0, dueAt: now, lastError: null },
  });
  if (result.count !== 1) throw notFound("Failed job");
  await audit(db, actor.userId, "Job", id, "job.retried");
}
