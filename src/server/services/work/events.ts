import { actorTimeZone, assertActiveMembers, assertVisibleClient, audit, notFound, stale, visibleClient, WorkError, type Actor, type WorkDb } from "./common";
import { notify } from "./notifications";

type EventInput = {
  type: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  clientId?: string | null;
  location?: string | null;
  link?: string | null;
  notes?: string | null;
  agenda?: string | null;
  attendeeIds?: string[];
  callLogId?: string;
  confirmConflicts?: boolean;
};

const eventInclude = {
  client: { select: { id: true, brandName: true } },
  attendees: { select: { userId: true, user: { select: { id: true, name: true } } } },
};

function assertInterval(startsAt: Date, endsAt: Date) {
  if (endsAt <= startsAt) throw new WorkError(400, "INVALID_INTERVAL", "The end time must be after the start time.", { field: "endsAt" });
}

/** Other events that overlap [startsAt, endsAt) for any of the same attendees. */
export async function findConflicts(db: WorkDb, attendeeIds: string[], startsAt: Date, endsAt: Date, excludeId?: string) {
  if (attendeeIds.length === 0) return [];
  return db.event.findMany({
    where: {
      deletedAt: null,
      AND: [visibleClient],
      ...(excludeId ? { id: { not: excludeId } } : {}),
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt },
      attendees: { some: { userId: { in: attendeeIds } } },
    },
    select: { id: true, title: true, startsAt: true, endsAt: true },
    take: 10,
  });
}

async function assertNoConflicts(db: WorkDb, confirm: boolean | undefined, attendeeIds: string[], startsAt: Date, endsAt: Date, excludeId?: string) {
  if (confirm) return;
  const conflicts = await findConflicts(db, attendeeIds, startsAt, endsAt, excludeId);
  if (conflicts.length) {
    throw new WorkError(409, "SCHEDULE_CONFLICT", "An attendee already has something at this time.", { conflicts });
  }
}

export async function getEvent(db: WorkDb, id: string) {
  const event = await db.event.findFirst({ where: { id, deletedAt: null, AND: [visibleClient] }, include: eventInclude });
  if (!event) throw notFound("Event");
  return event;
}

export async function createEvent(db: WorkDb, actor: Actor, input: EventInput) {
  const { attendeeIds = [], callLogId, confirmConflicts, ...data } = input;
  assertInterval(data.startsAt, data.endsAt);
  const sourceKey = callLogId ? `call:${callLogId}` : null;
  const id = await db.$transaction(async (tx: WorkDb) => {
    const client = await assertVisibleClient(tx, data.clientId);
    await assertActiveMembers(tx, attendeeIds);
    if (client?.doNotContact && data.type !== "INTERNAL") {
      throw new WorkError(409, "DO_NOT_CONTACT", "This client is marked do-not-contact.");
    }
    if (sourceKey) {
      const note = await tx.callLog.findFirst({ where: { id: callLogId, clientId: data.clientId ?? "", deletedAt: null } });
      if (!note) throw notFound("Call note");
      const existing = await tx.event.findUnique({ where: { sourceKey } });
      if (existing && !existing.deletedAt) {
        throw new WorkError(409, "ALREADY_LINKED", "A meeting was already created from this call note.", { eventId: existing.id });
      }
      if (existing) await tx.event.update({ where: { id: existing.id }, data: { sourceKey: null } });
    }
    await assertNoConflicts(tx, confirmConflicts, attendeeIds, data.startsAt, data.endsAt);
    const event = await tx.event.create({
      data: {
        ...data,
        sourceKey,
        createdById: actor.userId,
        attendees: { create: [...new Set(attendeeIds)].map((userId) => ({ userId })) },
      },
    });
    await audit(tx, actor.userId, "Event", event.id, "event.created", { type: data.type });
    await notify(tx, {
      recipientIds: attendeeIds.filter((userId) => userId !== actor.userId),
      type: "assignment",
      title: `You were added to: ${event.title}`,
      href: `/calendar?event=${event.id}`,
      key: `assign:event:${event.id}`,
    });
    return event.id as string;
  });
  return getEvent(db, id);
}

export async function updateEvent(db: WorkDb, actor: Actor, id: string, input: Partial<EventInput> & { expectedVersion: number }) {
  const { expectedVersion, attendeeIds, confirmConflicts, ...data } = input;
  delete data.callLogId;
  await db.$transaction(async (tx: WorkDb) => {
    const current = await tx.event.findFirst({ where: { id, deletedAt: null, AND: [visibleClient] }, include: { attendees: true } });
    if (!current) throw notFound("Event");
    if (current.version !== expectedVersion) throw stale();
    const startsAt = data.startsAt ?? current.startsAt;
    const endsAt = data.endsAt ?? current.endsAt;
    assertInterval(startsAt, endsAt);
    if (data.clientId) await assertVisibleClient(tx, data.clientId);
    const attendees = attendeeIds ?? current.attendees.map((row: { userId: string }) => row.userId);
    if (attendeeIds) await assertActiveMembers(tx, attendeeIds);
    const timeChanged = startsAt.getTime() !== current.startsAt.getTime() || endsAt.getTime() !== current.endsAt.getTime();
    if (timeChanged || attendeeIds) await assertNoConflicts(tx, confirmConflicts, attendees, startsAt, endsAt, id);
    const result = await tx.event.updateMany({
      where: { id, version: expectedVersion, deletedAt: null },
      data: { ...data, version: { increment: 1 } },
    });
    if (result.count !== 1) throw stale();
    if (attendeeIds) {
      await tx.eventAttendee.deleteMany({ where: { eventId: id } });
      if (attendeeIds.length) {
        await tx.eventAttendee.createMany({ data: [...new Set(attendeeIds)].map((userId) => ({ eventId: id, userId })) });
      }
    }
    await audit(tx, actor.userId, "Event", id, "event.updated", { rescheduled: timeChanged });
  });
  return getEvent(db, id);
}

export type CalendarItem = {
  key: string;
  kind: "event" | "task" | "followup" | "project" | "milestone";
  id: string;
  type: string;
  title: string;
  startsAt: Date;
  endsAt: Date | null;
  version: number;
  clientId: string | null;
  clientName: string | null;
  memberIds: string[];
  href: string;
};

/**
 * One feed derived from the source records, so a dated task, follow-up or
 * deadline is never copied into a separate calendar row.
 */
export async function getCalendar(
  db: WorkDb,
  actor: Actor,
  range: { from: Date; to: Date; memberId?: string; clientId?: string; type?: string },
) {
  const { from, to, memberId, clientId, type } = range;
  if (!(to > from) || to.getTime() - from.getTime() > 400 * 86_400_000) {
    throw new WorkError(400, "INVALID_RANGE", "Choose a range of up to 400 days.");
  }
  const window = { gte: from, lt: to };
  const clientWhere = clientId ? { clientId } : {};
  const [events, tasks, followUps, projects, milestones, timeZone] = await Promise.all([
    db.event.findMany({
      where: {
        deletedAt: null,
        AND: [visibleClient],
        startsAt: { lt: to },
        endsAt: { gt: from },
        ...clientWhere,
        ...(memberId ? { attendees: { some: { userId: memberId } } } : {}),
      },
      include: eventInclude,
      take: 3000,
    }),
    db.task.findMany({
      where: { deletedAt: null, AND: [visibleClient], dueAt: window, ...clientWhere, ...(memberId ? { assigneeId: memberId } : {}) },
      include: { client: { select: { brandName: true } }, column: { select: { terminal: true } } },
      take: 3000,
    }),
    db.client.findMany({
      where: {
        deletedAt: null,
        stage: { notIn: ["WON", "LOST"] },
        nextActionAt: window,
        ...(clientId ? { id: clientId } : {}),
        ...(memberId ? { ownerId: memberId } : {}),
      },
      select: { id: true, brandName: true, nextAction: true, nextActionAt: true, ownerId: true, version: true },
      take: 3000,
    }),
    db.project.findMany({
      where: { deletedAt: null, client: { deletedAt: null }, deadline: window, ...clientWhere, ...(memberId ? { ownerId: memberId } : {}) },
      include: { client: { select: { brandName: true } } },
      take: 1000,
    }),
    db.milestone.findMany({
      where: {
        dueAt: window,
        project: { deletedAt: null, client: { deletedAt: null }, ...clientWhere, ...(memberId ? { ownerId: memberId } : {}) },
      },
      include: { project: { include: { client: { select: { brandName: true } } } } },
      take: 2000,
    }),
    actorTimeZone(db, actor.userId),
  ]);

  const items: CalendarItem[] = [];
  for (const row of events) {
    items.push({
      key: `event:${row.id}`, kind: "event", id: row.id, type: row.type, title: row.title,
      startsAt: row.startsAt, endsAt: row.endsAt, version: row.version,
      clientId: row.clientId, clientName: row.client?.brandName ?? null,
      memberIds: row.attendees.map((a: { userId: string }) => a.userId), href: `/calendar?event=${row.id}`,
    });
  }
  for (const row of tasks) {
    items.push({
      key: `task:${row.id}`, kind: "task", id: row.id, type: "DEADLINE",
      title: `${row.column.terminal ? "Done: " : "Task: "}${row.title}`,
      startsAt: row.dueAt, endsAt: null, version: row.version,
      clientId: row.clientId, clientName: row.client?.brandName ?? null,
      memberIds: row.assigneeId ? [row.assigneeId] : [], href: `/tasks?task=${row.id}`,
    });
  }
  for (const row of followUps) {
    items.push({
      key: `followup:${row.id}`, kind: "followup", id: row.id, type: "FOLLOW_UP",
      title: `${row.brandName}: ${row.nextAction ?? "Follow up"}`,
      startsAt: row.nextActionAt, endsAt: null, version: row.version,
      clientId: row.id, clientName: row.brandName, memberIds: [row.ownerId], href: `/clients/${row.id}`,
    });
  }
  for (const row of projects) {
    items.push({
      key: `project:${row.id}`, kind: "project", id: row.id, type: "DEADLINE", title: `Deadline: ${row.name}`,
      startsAt: row.deadline, endsAt: null, version: row.version,
      clientId: row.clientId, clientName: row.client.brandName, memberIds: [row.ownerId], href: `/projects/${row.id}`,
    });
  }
  for (const row of milestones) {
    items.push({
      key: `milestone:${row.id}`, kind: "milestone", id: row.id, type: "DEADLINE", title: `Milestone: ${row.title}`,
      startsAt: row.dueAt, endsAt: null, version: row.version,
      clientId: row.project.clientId, clientName: row.project.client.brandName,
      memberIds: [row.project.ownerId], href: `/projects/${row.projectId}`,
    });
  }
  const filtered = type ? items.filter((item) => item.type === type) : items;
  filtered.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.key.localeCompare(b.key));
  return { items: filtered, timeZone };
}
