import { actorTimeZone, assertActiveMembers, assertVisibleClient, audit, notFound, stale, visibleClient, WorkError, type Actor, type WorkDb } from "./common";
import { notify } from "./notifications";
import { getCalendarDayBounds } from "@/lib/validation/clients";

export type TaskFilters = { assigneeId?: string; clientId?: string; priority?: string; due?: string };

const taskInclude = {
  client: { select: { id: true, brandName: true, clientCode: true } },
  project: { select: { id: true, name: true } },
  assignee: { select: { id: true, name: true } },
  checklist: { orderBy: [{ position: "asc" as const }, { id: "asc" as const }] },
  _count: { select: { comments: true, files: true } },
};

export async function getBoard(db: WorkDb, actor: Actor, filters: TaskFilters = {}, now = new Date()) {
  const timeZone = await actorTimeZone(db, actor.userId);
  const where: Record<string, unknown> = { deletedAt: null, AND: [visibleClient] };
  if (filters.assigneeId) where.assigneeId = filters.assigneeId;
  if (filters.clientId) where.clientId = filters.clientId;
  if (filters.priority) where.priority = filters.priority;
  if (filters.due === "week") {
    // From now's local day through the next 7 days, including overdue work.
    const { start } = getCalendarDayBounds(now, timeZone);
    where.dueAt = { lt: new Date(start.getTime() + 7 * 86_400_000) };
  }
  const [columns, tasks] = await Promise.all([
    db.taskColumn.findMany({ orderBy: { position: "asc" } }),
    db.task.findMany({
      where,
      include: taskInclude,
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      take: 2000,
    }),
  ]);
  return { columns, tasks, timeZone };
}

export async function getTask(db: WorkDb, id: string) {
  const task = await db.task.findFirst({
    where: { id, deletedAt: null, AND: [visibleClient] },
    include: {
      ...taskInclude,
      comments: { orderBy: { createdAt: "asc" }, include: { author: { select: { id: true, name: true } } } },
      files: { orderBy: { createdAt: "desc" }, select: { id: true, name: true, sizeBytes: true, createdAt: true } },
    },
  });
  if (!task) throw notFound("Task");
  return task;
}

/** Serializes ordering changes on a column to keep positions dense. */
async function lockColumn(tx: WorkDb, columnId: string) {
  const rows = await tx.$queryRaw`SELECT id FROM TaskColumn WHERE id = ${columnId} FOR UPDATE`;
  if (!Array.isArray(rows) || rows.length === 0) throw new WorkError(400, "INVALID_COLUMN", "Unknown column.");
}

type TaskInput = {
  title?: string;
  description?: string | null;
  clientId?: string | null;
  projectId?: string | null;
  assigneeId?: string | null;
  dueAt?: Date | null;
  priority?: string;
};

async function assertLinks(tx: WorkDb, input: TaskInput) {
  await assertVisibleClient(tx, input.clientId);
  if (input.projectId) {
    const project = await tx.project.findFirst({ where: { id: input.projectId, deletedAt: null } });
    if (!project) throw notFound("Project");
  }
  if (input.assigneeId) await assertActiveMembers(tx, [input.assigneeId]);
}

async function notifyAssignee(tx: WorkDb, actor: Actor, task: { id: string; title: string; assigneeId: string | null; version: number }) {
  if (!task.assigneeId || task.assigneeId === actor.userId) return;
  await notify(tx, {
    recipientIds: [task.assigneeId],
    type: "assignment",
    title: `Task assigned to you: ${task.title}`,
    href: `/tasks?task=${task.id}`,
    key: `assign:task:${task.id}:${task.version}`,
  });
}

export async function createTask(db: WorkDb, actor: Actor, input: TaskInput & { title: string; columnId: string }) {
  return db.$transaction(async (tx: WorkDb) => {
    await lockColumn(tx, input.columnId);
    await assertLinks(tx, input);
    const last = await tx.task.aggregate({ where: { columnId: input.columnId, deletedAt: null }, _max: { position: true } });
    const task = await tx.task.create({
      data: { ...input, position: (last._max.position ?? -1) + 1, createdById: actor.userId },
    });
    await audit(tx, actor.userId, "Task", task.id, "task.created", { columnId: task.columnId });
    await notifyAssignee(tx, actor, task);
    return task;
  });
}

export async function updateTask(db: WorkDb, actor: Actor, id: string, input: TaskInput & { expectedVersion: number }) {
  const { expectedVersion, ...data } = input;
  return db.$transaction(async (tx: WorkDb) => {
    const current = await tx.task.findFirst({ where: { id, deletedAt: null, AND: [visibleClient] } });
    if (!current) throw notFound("Task");
    await assertLinks(tx, data);
    const result = await tx.task.updateMany({
      where: { id, deletedAt: null, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    if (result.count !== 1) throw stale();
    const task = await tx.task.findUnique({ where: { id } });
    await audit(tx, actor.userId, "Task", id, "task.updated", { fields: Object.keys(data) });
    if (data.assigneeId && data.assigneeId !== current.assigneeId) await notifyAssignee(tx, actor, task);
    return task;
  });
}

export async function moveTask(db: WorkDb, actor: Actor, id: string, input: { expectedVersion: number; columnId: string; index: number }) {
  return db.$transaction(async (tx: WorkDb) => {
    const current = await tx.task.findFirst({ where: { id, deletedAt: null, AND: [visibleClient] } });
    if (!current) throw notFound("Task");
    // Lock in a stable order so opposite moves cannot deadlock.
    for (const columnId of [...new Set([current.columnId, input.columnId])].sort()) await lockColumn(tx, columnId);
    const moved = await tx.task.updateMany({
      where: { id, deletedAt: null, version: input.expectedVersion },
      data: { columnId: input.columnId, version: { increment: 1 } },
    });
    if (moved.count !== 1) throw stale();
    const siblings = await tx.task.findMany({
      where: { columnId: input.columnId, deletedAt: null, id: { not: id } },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    const order: string[] = siblings.map((row: { id: string }) => row.id);
    order.splice(Math.min(input.index, order.length), 0, id);
    for (let position = 0; position < order.length; position += 1) {
      // Raw update: reordering neighbours must not bump their edit versions.
      await tx.$executeRaw`UPDATE Task SET position = ${position} WHERE id = ${order[position]}`;
    }
    await audit(tx, actor.userId, "Task", id, "task.moved", { columnId: input.columnId, index: input.index });
    return tx.task.findUnique({ where: { id } });
  });
}

export async function renameColumn(db: WorkDb, actor: Actor, id: string, input: { expectedVersion: number; name: string }) {
  const result = await db.taskColumn.updateMany({
    where: { id, version: input.expectedVersion },
    data: { name: input.name, version: { increment: 1 } },
  });
  if (result.count !== 1) throw stale();
  await audit(db, actor.userId, "TaskColumn", id, "task_column.renamed", { name: input.name });
}

type Parent = { taskId: string } | { projectId: string };

async function assertParent(db: WorkDb, parent: Parent) {
  const row =
    "taskId" in parent
      ? await db.task.findFirst({ where: { id: parent.taskId, deletedAt: null, AND: [visibleClient] } })
      : await db.project.findFirst({ where: { id: parent.projectId, deletedAt: null, client: { deletedAt: null } } });
  if (!row) throw notFound("taskId" in parent ? "Task" : "Project");
}

export async function addChecklistItem(db: WorkDb, actor: Actor, parent: Parent, label: string) {
  await assertParent(db, parent);
  const position = await db.checklistItem.count({ where: parent });
  const item = await db.checklistItem.create({ data: { ...parent, label, position } });
  await audit(db, actor.userId, "ChecklistItem", item.id, "checklist.added", parent);
  return item;
}

export async function setChecklistItem(db: WorkDb, actor: Actor, itemId: string, checked: boolean | null) {
  const item = await db.checklistItem.findUnique({ where: { id: itemId } });
  if (!item) throw notFound("Checklist item");
  await assertParent(db, item.taskId ? { taskId: item.taskId } : { projectId: item.projectId });
  if (checked === null) {
    await db.checklistItem.delete({ where: { id: itemId } });
  } else {
    await db.checklistItem.update({
      where: { id: itemId },
      data: { checked, completedById: checked ? actor.userId : null, completedAt: checked ? new Date() : null },
    });
  }
  await audit(db, actor.userId, "ChecklistItem", itemId, checked === null ? "checklist.removed" : "checklist.toggled", { checked });
}

export async function addTaskComment(db: WorkDb, actor: Actor, taskId: string, input: { body: string; mentionUserIds: string[] }) {
  return db.$transaction(async (tx: WorkDb) => {
    const task = await tx.task.findFirst({ where: { id: taskId, deletedAt: null, AND: [visibleClient] } });
    if (!task) throw notFound("Task");
    await assertActiveMembers(tx, input.mentionUserIds);
    const comment = await tx.taskComment.create({ data: { taskId, authorId: actor.userId, body: input.body } });
    await audit(tx, actor.userId, "Task", taskId, "task.commented", { commentId: comment.id });
    await notify(tx, {
      recipientIds: input.mentionUserIds.filter((userId) => userId !== actor.userId),
      type: "mention",
      title: `You were mentioned on task: ${task.title}`,
      href: `/tasks?task=${taskId}`,
      key: `mention:${comment.id}`,
    });
    return comment;
  });
}
