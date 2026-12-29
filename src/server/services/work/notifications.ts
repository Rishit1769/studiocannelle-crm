import { actorTimeZone, type Actor, type WorkDb } from "./common";

export type NotifyInput = {
  recipientIds: string[];
  type: "mention" | "assignment" | "team-input" | "won" | "reminder" | "enquiry" | "digest" | "client" | "followup" | "system";
  title: string;
  href: string;
  /** Stable per-event key; the recipient id is appended. */
  key: string;
  /** Extra data the email job uses to re-check record state before sending. */
  check?: DeliveryCheck | null;
};

/** The record and time a reminder was queued for. */
export type DeliveryCheck =
  | { eventId: string; startsAt: string }
  | { taskId: string; at: string }
  | { clientId: string; at: string };

export async function notifyEveryone(
  db: WorkDb,
  input: Omit<NotifyInput, "recipientIds">,
  now: Date = new Date(),
): Promise<number> {
  const users = await db.user.findMany({ where: { state: "ACTIVE" }, select: { id: true } });
  return notify(db, { ...input, recipientIds: users.map((user: { id: string }) => user.id) }, now);
}

/**
 * Idempotent fan-out to the in-app inbox and, when the recipient opted in, to
 * the email outbox. Replays with the same key create nothing.
 */
export async function notify(db: WorkDb, input: NotifyInput, now: Date = new Date()): Promise<number> {
  const ids = [...new Set(input.recipientIds)];
  if (ids.length === 0) return 0;
  const users = await db.user.findMany({
    where: { id: { in: ids }, state: "ACTIVE" },
    select: { id: true, notificationPref: true, _count: { select: { pushSubscriptions: true } } },
  });
  let created = 0;
  for (const user of users) {
    const pref = user.notificationPref;
    const dedupeKey = `${input.key}:${user.id}`.slice(0, 191);
    if (!pref || pref.inApp) {
      const result = await db.notification.createMany({
        data: [
          {
            recipientId: user.id,
            type: input.type,
            title: input.title.slice(0, 300),
            href: input.href,
            dedupeKey,
            createdAt: now,
          },
        ],
        skipDuplicates: true,
      });
      created += result.count;
    }
    if (pref?.email) {
      await db.job.createMany({
        data: [
          {
            type: "email",
            dedupeKey,
            dueAt: now,
            payload: { userId: user.id, kind: input.type, href: input.href, check: input.check ?? null },
          },
        ],
        skipDuplicates: true,
      });
    }
    if ((user._count?.pushSubscriptions ?? 0) > 0) {
      await db.job.createMany({
        data: [
          {
            type: "push",
            dedupeKey: `${dedupeKey}:push`.slice(0, 191),
            dueAt: now,
            payload: { userId: user.id, title: input.title.slice(0, 300), kind: input.type, href: input.href, check: input.check ?? null },
          },
        ],
        skipDuplicates: true,
      });
    }
  }
  return created;
}

export async function listNotifications(db: WorkDb, actor: Actor) {
  const [items, unread, timeZone] = await Promise.all([
    db.notification.findMany({
      where: { recipientId: actor.userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 100,
    }),
    db.notification.count({ where: { recipientId: actor.userId, readAt: null } }),
    actorTimeZone(db, actor.userId),
  ]);
  return { items, unread, timeZone };
}

/** Marks one notification, or all of them when `id` is omitted. */
export async function markNotifications(db: WorkDb, actor: Actor, id: string | null, read: boolean) {
  await db.notification.updateMany({
    where: { recipientId: actor.userId, ...(id ? { id } : {}) },
    data: { readAt: read ? new Date() : null },
  });
}

export async function getPreferences(db: WorkDb, actor: Actor) {
  const row = await db.notificationPreference.findUnique({ where: { userId: actor.userId } });
  return {
    inApp: row?.inApp ?? true,
    email: row?.email ?? false,
    reminders: row?.reminders ?? true,
    digest: row?.digest ?? true,
    digestTime: row?.digestTime ?? "09:00",
  };
}

export async function savePreferences(
  db: WorkDb,
  actor: Actor,
  input: { inApp: boolean; email: boolean; reminders: boolean; digest: boolean; digestTime: string },
) {
  await db.notificationPreference.upsert({
    where: { userId: actor.userId },
    create: { userId: actor.userId, ...input },
    update: input,
  });
  return getPreferences(db, actor);
}
