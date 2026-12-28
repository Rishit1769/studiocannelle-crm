import { assertActiveMembers, assertVisibleClient, audit, notFound, stale, WorkError, type Actor, type WorkDb } from "./common";

type ProjectStatus = "ONBOARDING" | "ACTIVE" | "ON_HOLD" | "COMPLETED";

const visible = { deletedAt: null, client: { deletedAt: null } };

const listInclude = {
  client: { select: { id: true, brandName: true, clientCode: true } },
  owner: { select: { id: true, name: true } },
  services: { include: { service: { select: { id: true, name: true } } } },
  milestones: { orderBy: [{ dueAt: "asc" as const }, { createdAt: "asc" as const }] },
  checklist: { orderBy: [{ position: "asc" as const }, { id: "asc" as const }] },
  tasks: { where: { deletedAt: null }, select: { id: true, title: true, columnId: true, dueAt: true } },
};

type Countable = {
  checklist: { checked: boolean }[];
  milestones: { state: string }[];
  tasks: { columnId: string }[];
};

/** Share of onboarding items, milestones and tasks that are finished. */
export function projectProgress(project: Countable) {
  const total = project.checklist.length + project.milestones.length + project.tasks.length;
  const done =
    project.checklist.filter((item) => item.checked).length +
    project.milestones.filter((item) => item.state === "DONE").length +
    project.tasks.filter((item) => item.columnId === "done").length;
  return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
}

export async function listProjects(db: WorkDb, filters: { clientId?: string; status?: string; ownerId?: string } = {}) {
  const rows = await db.project.findMany({
    where: {
      ...visible,
      ...(filters.clientId ? { clientId: filters.clientId } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.ownerId ? { ownerId: filters.ownerId } : {}),
    },
    include: listInclude,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 500,
  });
  return { items: rows.map((row: Countable) => ({ ...row, progress: projectProgress(row) })) };
}

export async function getProject(db: WorkDb, id: string) {
  const project = await db.project.findFirst({
    where: { id, ...visible },
    include: {
      ...listInclude,
      files: { orderBy: { createdAt: "desc" }, select: { id: true, name: true, sizeBytes: true } },
    },
  });
  if (!project) throw notFound("Project");
  return { ...project, progress: projectProgress(project) };
}

export async function createProject(
  db: WorkDb,
  actor: Actor,
  input: { clientId: string; name: string; ownerId: string; deadline?: Date | null; serviceIds: string[] },
) {
  const { serviceIds, ...data } = input;
  return db.$transaction(async (tx: WorkDb) => {
    await assertVisibleClient(tx, data.clientId);
    await assertActiveMembers(tx, [data.ownerId]);
    const unique = [...new Set(serviceIds)];
    if (unique.length && (await tx.service.count({ where: { id: { in: unique } } })) !== unique.length) {
      throw new WorkError(400, "INVALID_SERVICE", "Choose services from the list.");
    }
    const project = await tx.project.create({
      data: { ...data, services: { create: unique.map((serviceId) => ({ serviceId })) } },
    });
    await audit(tx, actor.userId, "Project", project.id, "project.created", { clientId: data.clientId });
    return project;
  });
}

export async function updateProject(
  db: WorkDb,
  actor: Actor,
  id: string,
  input: { expectedVersion: number; name?: string; ownerId?: string; deadline?: Date | null; status?: ProjectStatus; deliveryStatus?: string },
) {
  const { expectedVersion, ...data } = input;
  return db.$transaction(async (tx: WorkDb) => {
    const current = await tx.project.findFirst({ where: { id, ...visible } });
    if (!current) throw notFound("Project");
    if (data.ownerId) await assertActiveMembers(tx, [data.ownerId]);
    const result = await tx.project.updateMany({
      where: { id, deletedAt: null, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    if (result.count !== 1) throw stale();
    await audit(tx, actor.userId, "Project", id, "project.updated", { fields: Object.keys(data) });
    return tx.project.findUnique({ where: { id } });
  });
}

export async function addMilestone(db: WorkDb, actor: Actor, projectId: string, input: { title: string; dueAt?: Date | null }) {
  const project = await db.project.findFirst({ where: { id: projectId, ...visible } });
  if (!project) throw notFound("Project");
  const milestone = await db.milestone.create({ data: { projectId, title: input.title, dueAt: input.dueAt ?? null } });
  await audit(db, actor.userId, "Milestone", milestone.id, "milestone.added", { projectId });
  return milestone;
}

async function visibleMilestone(db: WorkDb, id: string) {
  const milestone = await db.milestone.findFirst({ where: { id, project: visible } });
  if (!milestone) throw notFound("Milestone");
  return milestone;
}

export async function updateMilestone(
  db: WorkDb,
  actor: Actor,
  id: string,
  input: { expectedVersion: number; title?: string; dueAt?: Date | null; state?: "PENDING" | "IN_PROGRESS" | "DONE" },
) {
  const { expectedVersion, ...data } = input;
  await visibleMilestone(db, id);
  const result = await db.milestone.updateMany({
    where: { id, version: expectedVersion },
    data: { ...data, version: { increment: 1 } },
  });
  if (result.count !== 1) throw stale();
  await audit(db, actor.userId, "Milestone", id, "milestone.updated", { fields: Object.keys(data) });
  return db.milestone.findUnique({ where: { id } });
}

export async function removeMilestone(db: WorkDb, actor: Actor, id: string) {
  const milestone = await visibleMilestone(db, id);
  await db.milestone.delete({ where: { id } });
  await audit(db, actor.userId, "Milestone", id, "milestone.removed", { projectId: milestone.projectId });
}
