import { updateEvent } from "@/server/services/work/events";
import { notFound, visibleClient, WorkError, type Actor, type WorkDb } from "@/server/services/work/common";
import { accessToken, type GoogleConfig } from "./oauth";

const BASE = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

type Remote = {
  id: string; status?: string; updated: string; summary?: string;
  start?: { dateTime?: string }; end?: { dateTime?: string };
};
type LocalEvent = { id: string; title: string; startsAt: Date; endsAt: Date; location: string | null; version: number };

/** Deterministic, so a retried insert cannot create a duplicate. Google allows 0-9 and a-v. */
export async function externalEventId(eventId: string, userId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${eventId}:${userId}`));
  return Buffer.from(digest).toString("hex").slice(0, 40);
}

function api(config: GoogleConfig, token: string) {
  return async (method: string, path = "", body?: unknown) => {
    const response = await config.fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ([404, 409, 410].includes(response.status)) return { status: response.status, data: null };
    if (!response.ok) throw new WorkError(502, "PROVIDER_ERROR", `Google Calendar returned ${response.status}.`);
    return { status: response.status, data: response.status === 204 ? null : ((await response.json()) as Remote) };
  };
}

// Notes and attendee addresses stay in the CRM.
const toRemote = (event: LocalEvent) => ({
  status: "confirmed",
  summary: event.title,
  location: event.location ?? undefined,
  start: { dateTime: event.startsAt.toISOString() },
  end: { dateTime: event.endsAt.toISOString() },
});

/**
 * Two-way sync for CRM events the user attends. Personal Google events are
 * never imported into the shared workspace. When both sides changed, nothing is
 * overwritten: the conflict is stored for the user to resolve.
 */
export async function syncCalendar(db: WorkDb, config: GoogleConfig, actor: Actor, now = new Date()) {
  const call = api(config, await accessToken(db, config, actor.userId, "calendar"));
  const summary = { pushed: 0, pulled: 0, removed: 0, conflicts: 0 };
  const events = await db.event.findMany({
    where: {
      deletedAt: null, AND: [visibleClient],
      endsAt: { gt: new Date(now.getTime() - 30 * 86_400_000) },
      attendees: { some: { userId: actor.userId } },
    },
  });
  const mappings = await db.eventSync.findMany({
    where: { userId: actor.userId },
    include: { event: { include: { attendees: true, client: { select: { deletedAt: true } } } } },
  });

  for (const map of mappings) {
    const { event } = map;
    const gone =
      event.deletedAt || event.client?.deletedAt || !event.attendees.some((a: { userId: string }) => a.userId === actor.userId);
    if (!gone) continue;
    await call("DELETE", `/${map.externalId}`);
    await db.eventSync.delete({ where: { eventId_userId: { eventId: map.eventId, userId: actor.userId } } });
    summary.removed += 1;
  }

  for (const event of events) {
    const map = mappings.find((m: { eventId: string }) => m.eventId === event.id);
    const key = { eventId_userId: { eventId: event.id, userId: actor.userId } };
    if (!map) {
      const externalId = await externalEventId(event.id, actor.userId);
      let result = await call("POST", "", { id: externalId, ...toRemote(event) });
      // Already exists from an interrupted run (or was deleted): write over it.
      if (result.status === 409) result = await call("PATCH", `/${externalId}`, toRemote(event));
      if (!result.data) continue;
      const data = { externalId, externalUpdated: result.data.updated, localVersion: event.version };
      await db.eventSync.upsert({ where: key, create: { eventId: event.id, userId: actor.userId, ...data }, update: data });
      summary.pushed += 1;
      continue;
    }
    const remote = (await call("GET", `/${map.externalId}`)).data;
    const removedRemotely = !remote || remote.status === "cancelled";
    const remoteChanged = removedRemotely || remote.updated !== map.externalUpdated;
    const localChanged = event.version !== map.localVersion;
    if (!remoteChanged && !localChanged) continue;
    const timed = remote?.start?.dateTime && remote.end?.dateTime;

    if (removedRemotely || (remoteChanged && (localChanged || !timed))) {
      // Deleting in Google never deletes the shared CRM record.
      await db.eventSync.update({
        where: key,
        data: {
          conflict: removedRemotely
            ? { removed: true }
            : { title: remote.summary ?? "", startsAt: remote.start?.dateTime ?? null, endsAt: remote.end?.dateTime ?? null },
        },
      });
      summary.conflicts += 1;
    } else if (remoteChanged) {
      const next = await updateEvent(db, actor, event.id, {
        expectedVersion: event.version,
        title: (remote!.summary || event.title).slice(0, 200),
        startsAt: new Date(remote!.start!.dateTime!),
        endsAt: new Date(remote!.end!.dateTime!),
        confirmConflicts: true,
      });
      await db.eventSync.update({ where: key, data: { externalUpdated: remote!.updated, localVersion: next.version } });
      summary.pulled += 1;
    } else {
      const result = await call("PATCH", `/${map.externalId}`, toRemote(event));
      if (!result.data) continue;
      await db.eventSync.update({ where: key, data: { externalUpdated: result.data.updated, localVersion: event.version } });
      summary.pushed += 1;
    }
  }
  return summary;
}

export async function listSyncConflicts(db: WorkDb, actor: Actor) {
  const rows = await db.eventSync.findMany({
    where: { userId: actor.userId },
    include: { event: { select: { title: true, startsAt: true } } },
  });
  return rows.filter((row: { conflict: unknown }) => row.conflict);
}

export async function resolveSyncConflict(
  db: WorkDb, config: GoogleConfig, actor: Actor, eventId: string, keep: "crm" | "google",
) {
  const key = { eventId_userId: { eventId, userId: actor.userId } };
  const map = await db.eventSync.findUnique({ where: key, include: { event: true } });
  if (!map?.conflict) throw notFound("Conflict");
  const call = api(config, await accessToken(db, config, actor.userId, "calendar"));
  const remote = (await call("GET", `/${map.externalId}`)).data;
  if (keep === "crm") {
    let result = remote ? await call("PATCH", `/${map.externalId}`, toRemote(map.event)) : null;
    result ??= await call("POST", "", { id: map.externalId, ...toRemote(map.event) });
    if (!result.data) throw new WorkError(502, "PROVIDER_ERROR", "Google could not restore that event.");
    await db.eventSync.update({
      where: key,
      data: { externalUpdated: result.data.updated, localVersion: map.event.version },
    });
  } else {
    if (!remote || remote.status === "cancelled" || !remote.start?.dateTime || !remote.end?.dateTime) {
      // Stop mirroring this event for this user; the CRM record stays.
      await db.eventAttendee.deleteMany({ where: { eventId, userId: actor.userId } });
      await db.eventSync.delete({ where: key });
      return;
    }
    const next = await updateEvent(db, actor, eventId, {
      expectedVersion: map.event.version,
      title: (remote.summary || map.event.title).slice(0, 200),
      startsAt: new Date(remote.start.dateTime),
      endsAt: new Date(remote.end.dateTime),
      confirmConflicts: true,
    });
    await db.eventSync.update({ where: key, data: { externalUpdated: remote.updated, localVersion: next.version } });
  }
  await db.$executeRaw`UPDATE EventSync SET conflict = NULL WHERE eventId = ${eventId} AND userId = ${actor.userId}`;
}

/** Scheduler entry point; one member's failure does not stop the others. */
export async function syncAllCalendars(db: WorkDb, config: GoogleConfig) {
  const connections = await db.integrationConnection.findMany({
    where: { provider: "calendar", user: { state: "ACTIVE" } },
    select: { userId: true },
  });
  let failed = 0;
  for (const { userId } of connections) {
    try {
      await syncCalendar(db, config, { userId });
    } catch (error) {
      failed += 1;
      console.error(JSON.stringify({ level: "error", at: "calendar-sync", userId, message: error instanceof Error ? error.message : "unknown" }));
    }
  }
  return { members: connections.length, failed };
}
