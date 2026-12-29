import { CLIENT_STAGES } from "@/lib/validation/clients/constants";
import { DEFAULT_STALE_DAYS } from "@/lib/validation/work";
import { actorTimeZone, audit, type Actor, type WorkDb } from "./common";

export const STALE_DAYS_KEY = "workspace.stale-days";
export const PIPELINE_COLUMN_LIMIT = 50;

export async function getStaleDays(db: WorkDb): Promise<number> {
  const row = await db.workspaceSetting.findUnique({ where: { key: STALE_DAYS_KEY } });
  const value = Number(row?.value);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_STALE_DAYS;
}

export async function setStaleDays(db: WorkDb, actor: Actor, staleDays: number) {
  await db.workspaceSetting.upsert({
    where: { key: STALE_DAYS_KEY },
    create: { key: STALE_DAYS_KEY, value: staleDays, updatedById: actor.userId },
    update: { value: staleDays, updatedById: actor.userId, version: { increment: 1 } },
  });
  await audit(db, actor.userId, "WorkspaceSetting", STALE_DAYS_KEY, "settings.stale_days", { staleDays });
}

/**
 * Meaningful activity is a logged contact, a note/comment or a stage change.
 * Page views and ordinary field edits do not count.
 */
function staleWhere(cutoff: Date) {
  return {
    createdAt: { lt: cutoff },
    callLogs: {
      none: {
        deletedAt: null,
        OR: [{ calledAt: { gte: cutoff } }, { comments: { some: { deletedAt: null, createdAt: { gte: cutoff } } } }],
      },
    },
    stageHistory: { none: { changedAt: { gte: cutoff } } },
    generalNotes: { none: { deletedAt: null, updatedAt: { gte: cutoff } } },
    followUpCompletions: { none: { completedAt: { gte: cutoff } } },
  };
}

export async function getPipeline(
  db: WorkDb,
  actor: Actor,
  filters: { ownerId?: string; staleOnly?: boolean } = {},
  now = new Date(),
) {
  const staleDays = await getStaleDays(db);
  const cutoff = new Date(now.getTime() - staleDays * 86_400_000);
  const base = { deletedAt: null, ...(filters.ownerId ? { ownerId: filters.ownerId } : {}) };
  const columns = await Promise.all(
    CLIENT_STAGES.map(async (stage) => {
      const open = stage !== "WON" && stage !== "LOST";
      const where = { ...base, stage, ...(filters.staleOnly ? (open ? staleWhere(cutoff) : { id: "" }) : {}) };
      const [rows, total] = await Promise.all([
        db.client.findMany({
          where,
          orderBy: [{ nextActionAt: "asc" }, { updatedAt: "desc" }, { id: "asc" }],
          take: PIPELINE_COLUMN_LIMIT,
          select: {
            id: true, clientCode: true, brandName: true, priority: true, estimatedValue: true, currency: true,
            nextAction: true, nextActionAt: true, version: true, doNotContact: true,
            owner: { select: { id: true, name: true } },
          },
        }),
        db.client.count({ where }),
      ]);
      const staleIds = new Set<string>(
        open && rows.length
          ? (
              await db.client.findMany({
                where: { id: { in: rows.map((row: { id: string }) => row.id) }, ...staleWhere(cutoff) },
                select: { id: true },
              })
            ).map((row: { id: string }) => row.id)
          : [],
      );
      return {
        stage,
        total,
        cards: rows.map((row: { id: string; estimatedValue: unknown }) => ({
          ...row,
          estimatedValue: row.estimatedValue === null ? null : String(row.estimatedValue),
          stale: staleIds.has(row.id),
        })),
      };
    }),
  );
  return { columns, staleDays, timeZone: await actorTimeZone(db, actor.userId) };
}
