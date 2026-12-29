import { CLIENT_STAGES, type ClientStageValue } from "@/lib/validation/clients/constants";
import { DEFAULT_STALE_DAYS } from "@/lib/validation/work";
import { actorTimeZone, audit, notFound, stale, WorkError, type Actor, type WorkDb } from "./common";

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

const touchInclude = {
  touches: {
    include: { tickedBy: { select: { id: true, name: true } } },
    orderBy: { kind: "asc" as const },
  },
};

const cardSelect = {
  id: true, clientCode: true, brandName: true, priority: true, estimatedValue: true, currency: true,
  nextAction: true, nextActionAt: true, version: true, doNotContact: true, createdAt: true,
  owner: { select: { id: true, name: true } },
  ...touchInclude,
};

function searchWhere(q: string) {
  const needle = q.trim();
  if (!needle) return {};
  return {
    OR: [
      { brandName: { contains: needle } },
      { clientCode: { contains: needle } },
      { nextAction: { contains: needle } },
      { city: { contains: needle } },
      { contacts: { some: { deletedAt: null, OR: [
        { name: { contains: needle } },
        { email: { contains: needle } },
        { phone: { contains: needle } },
      ] } } },
    ],
  };
}

export type PipelineSort = "priority" | "latest" | "oldest" | "az";
function pipelineOrder(sort: PipelineSort): Array<Record<string, unknown>> {
  if (sort === "latest") return [{ createdAt: "desc" }, { id: "asc" }];
  if (sort === "oldest") return [{ createdAt: "asc" }, { id: "asc" }];
  if (sort === "az") return [{ brandName: "asc" }, { id: "asc" }];
  return [{ nextActionAt: "asc" }, { updatedAt: "desc" }, { id: "asc" }];
}

export async function getPipeline(
  db: WorkDb,
  actor: Actor,
  filters: { ownerId?: string; staleOnly?: boolean; stages?: readonly ClientStageValue[] } = {},
  now = new Date(),
) {
  const staleDays = await getStaleDays(db);
  const cutoff = new Date(now.getTime() - staleDays * 86_400_000);
  const base = { deletedAt: null, ...(filters.ownerId ? { ownerId: filters.ownerId } : {}) };
  const stages = filters.stages ?? CLIENT_STAGES;
  const columns = await Promise.all(
    stages.map(async (stage) => {
      const open = stage !== "WON" && stage !== "LOST";
      const where = { ...base, stage, ...(filters.staleOnly ? (open ? staleWhere(cutoff) : { id: "" }) : {}) };
      const [rows, total] = await Promise.all([
        db.client.findMany({
          where,
          orderBy: [{ pipelinePosition: "asc" }, { nextActionAt: "asc" }, { updatedAt: "desc" }, { id: "asc" }],
          take: PIPELINE_COLUMN_LIMIT,
          select: cardSelect,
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


/** Reorder a client within its current pipeline column without bumping sibling versions. */
export async function reorderPipeline(
  db: WorkDb,
  actor: Actor,
  clientId: string,
  input: { expectedVersion: number; index: number },
) {
  return db.$transaction(async (tx: WorkDb) => {
    const current = await tx.client.findFirst({ where: { id: clientId, deletedAt: null } });
    if (!current) throw notFound("Client");
    if (current.version !== input.expectedVersion) throw stale();
    const siblings = await tx.client.findMany({
      where: { stage: current.stage, deletedAt: null, id: { not: clientId } },
      orderBy: [{ pipelinePosition: "asc" }, { nextActionAt: "asc" }, { updatedAt: "desc" }, { id: "asc" }],
      select: { id: true },
    });
    const order: string[] = siblings.map((row: { id: string }) => row.id);
    order.splice(Math.min(Math.max(input.index, 0), order.length), 0, clientId);
    for (let position = 0; position < order.length; position += 1) {
      await tx.$executeRaw`UPDATE Client SET pipelinePosition = ${position} WHERE id = ${order[position]}`;
    }
    const nextVersion = current.version + 1;
    await tx.client.updateMany({ where: { id: clientId, version: input.expectedVersion }, data: { version: { increment: 1 } } });
    await audit(tx, actor.userId, "Client", clientId, "client.pipeline_reordered", { stage: current.stage, index: input.index });
    return { id: clientId, version: nextVersion, stage: current.stage, index: Math.min(Math.max(input.index, 0), order.length - 1) };
  });
}


export async function getPipelineColumn(
  db: WorkDb,
  actor: Actor,
  input: {
    stage: ClientStageValue;
    ownerId?: string;
    staleOnly?: boolean;
    q?: string;
    sort?: PipelineSort;
    offset?: number;
    limit?: number;
    allowedStages?: readonly ClientStageValue[];
  },
  now = new Date(),
) {
  if (input.allowedStages && !input.allowedStages.includes(input.stage)) {
    throw new WorkError(403, "PIPELINE_STAGE_FORBIDDEN", "This stage is not in your pipeline view.");
  }
  const staleDays = await getStaleDays(db);
  const cutoff = new Date(now.getTime() - staleDays * 86_400_000);
  const open = input.stage !== "WON" && input.stage !== "LOST";
  const sort: PipelineSort = input.sort && ["priority", "latest", "oldest", "az"].includes(input.sort) ? input.sort : "priority";
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  const offset = Math.max(input.offset ?? 0, 0);
  const where = {
    deletedAt: null,
    stage: input.stage,
    ...(input.ownerId ? { ownerId: input.ownerId } : {}),
    ...(input.staleOnly ? (open ? staleWhere(cutoff) : { id: "" }) : {}),
    ...searchWhere(input.q ?? ""),
  };
  const [rows, total] = await Promise.all([
    db.client.findMany({
      where,
      orderBy: pipelineOrder(sort),
      take: limit,
      skip: offset,
      select: cardSelect,
    }),
    db.client.count({ where }),
  ]);
  const staleIds = new Set<string>(
    open && rows.length
      ? (await db.client.findMany({
          where: { id: { in: rows.map((row: { id: string }) => row.id) }, ...staleWhere(cutoff) },
          select: { id: true },
        })).map((row: { id: string }) => row.id)
      : [],
  );
  return {
    stage: input.stage,
    total,
    offset,
    limit,
    sort,
    q: input.q ?? "",
    staleDays,
    timeZone: await actorTimeZone(db, actor.userId),
    cards: rows.map((row: { id: string; estimatedValue: unknown }) => ({
      ...row,
      estimatedValue: row.estimatedValue === null ? null : String(row.estimatedValue),
      stale: staleIds.has(row.id),
    })),
  };
}
