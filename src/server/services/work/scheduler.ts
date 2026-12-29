import { getGeneral } from "@/server/services/workspace/general";
import { getCalendarDayBounds, resolveTimeZone } from "@/lib/validation/clients";
import { visibleClient, type WorkDb } from "./common";
import { notify, notifyEveryone, type DeliveryCheck } from "./notifications";

const HOUR = 3_600_000;
export const REMINDER_OFFSETS = [
  { label: "1d", ms: 24 * HOUR, text: "Tomorrow" },
  { label: "1h", ms: HOUR, text: "Within an hour" },
] as const;
export const MAX_EMAIL_ATTEMPTS = 5;

export type EmailMessage = { to: string; subject: string; text: string; idempotencyKey: string };
export type EmailTransport = (message: EmailMessage) => Promise<void>;

/** Real sending is opt-in: without both variables, nothing ever leaves. */
export function resendTransport(env: { RESEND_API_KEY?: string; EMAIL_FROM?: string }): EmailTransport | null {
  const { RESEND_API_KEY: key, EMAIL_FROM: from } = env;
  if (!key || !from) return null;
  return async ({ to, subject, text, idempotencyKey }) => {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ from, to, subject, text }),
    });
    if (!response.ok) throw new Error(`Email provider returned ${response.status}.`);
  };
}

function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  const [hour, minute] = parts.split(":").map(Number);
  return hour! * 60 + minute!;
}

const localDate = (now: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);

async function queueReminders(db: WorkDb, now: Date): Promise<number> {
  const horizon = new Date(now.getTime() + 24 * HOUR);
  const window = { gt: now, lte: horizon };
  const [events, tasks, followUps] = await Promise.all([
    db.event.findMany({
      where: { deletedAt: null, AND: [visibleClient], startsAt: window },
      include: { attendees: true, client: { select: { doNotContact: true } } },
    }),
    db.task.findMany({
      where: { deletedAt: null, AND: [visibleClient], dueAt: window, assigneeId: { not: null }, column: { terminal: false } },
    }),
    db.client.findMany({
      where: { deletedAt: null, doNotContact: false, stage: { notIn: ["WON", "LOST"] }, nextActionAt: window },
      select: { id: true, brandName: true, ownerId: true, nextActionAt: true },
    }),
  ]);
  const targets = [
    ...events
      .filter((e: { type: string; client: { doNotContact: boolean } | null }) => !(e.type === "FOLLOW_UP" && e.client?.doNotContact))
      .map((e: { id: string; title: string; startsAt: Date; attendees: { userId: string }[] }) => ({
        ref: `event:${e.id}`, title: e.title, at: e.startsAt, href: `/calendar?event=${e.id}`,
        users: e.attendees.map((a) => a.userId), check: { eventId: e.id, startsAt: e.startsAt.toISOString() },
      })),
    ...tasks.map((t: { id: string; title: string; dueAt: Date; assigneeId: string }) => ({
      ref: `task:${t.id}`, title: t.title, at: t.dueAt, href: `/tasks?task=${t.id}`, users: [t.assigneeId], check: { taskId: t.id, at: t.dueAt.toISOString() },
    })),
    ...followUps.map((c: { id: string; brandName: string; nextActionAt: Date; ownerId: string }) => ({
      ref: `followup:${c.id}`, title: `Follow up with ${c.brandName}`, at: c.nextActionAt, href: `/clients/${c.id}`,
      users: [c.ownerId], check: { clientId: c.id, at: c.nextActionAt.toISOString() },
    })),
  ];
  const optedOut = new Set<string>(
    (await db.notificationPreference.findMany({ where: { reminders: false }, select: { userId: true } })).map(
      (row: { userId: string }) => row.userId,
    ),
  );
  let created = 0;
  for (const target of targets) {
    const lead = target.at.getTime() - now.getTime();
    // Only the nearest applicable offset, so a late booking is not told twice.
    const offset = [...REMINDER_OFFSETS].reverse().find((candidate) => lead <= candidate.ms);
    if (!offset) continue;
    created += await notify(
      db,
      {
        recipientIds: target.users.filter((id: string) => !optedOut.has(id)),
        type: "reminder",
        title: `${offset.text}: ${target.title}`,
        href: target.href,
        // Includes the time, so rescheduling produces a fresh reminder.
        key: `rem:${target.ref}:${target.at.getTime()}:${offset.label}`,
        check: target.check,
      },
      now,
    );
  }
  return created;
}

async function queueDigests(db: WorkDb, now: Date): Promise<number> {
  const users = await db.user.findMany({
    where: { state: "ACTIVE" },
    select: { id: true, timezone: true, notificationPref: true },
  });
  let created = 0;
  for (const user of users) {
    if (user.notificationPref && !user.notificationPref.digest) continue;
    const timeZone = resolveTimeZone(user.timezone);
    const [hour, minute] = (user.notificationPref?.digestTime ?? "09:00").split(":").map(Number);
    if (localMinutes(now, timeZone) < hour! * 60 + minute!) continue;
    const { end } = getCalendarDayBounds(now, timeZone);
    const [followUps, tasks, unread] = await Promise.all([
      db.client.count({
        where: { deletedAt: null, doNotContact: false, ownerId: user.id, stage: { notIn: ["WON", "LOST"] }, nextActionAt: { lt: end } },
      }),
      db.task.count({
        where: { deletedAt: null, AND: [visibleClient], assigneeId: user.id, column: { terminal: false }, dueAt: { lt: end } },
      }),
      db.callLog.count({
        where: { deletedAt: null, client: { deletedAt: null }, noteReads: { none: { userId: user.id } } },
      }),
    ]);
    if (followUps + tasks + unread === 0) continue;
    created += await notify(
      db,
      {
        recipientIds: [user.id],
        type: "digest",
        title: `Today: ${followUps} follow-ups due or overdue, ${tasks} tasks due, ${unread} unread notes`,
        href: "/",
        key: `digest:${localDate(now, timeZone)}`,
      },
      now,
    );
  }
  return created;
}


async function queueLeadReminder(db: WorkDb, now: Date): Promise<number> {
  const period = Math.floor(now.getTime() / (7 * 24 * HOUR));
  return notifyEveryone(
    db,
    {
      type: "system",
      title: "Add new leads: keep the pipeline fresh",
      href: "/clients/new",
      key: `lead-reminder:${period}`,
    },
    now,
  );
}

/**
 * Re-reads the record behind a queued reminder. Anything cancelled, finished,
 * rescheduled, reassigned or blocked since queueing is no longer worth sending.
 */
async function isStillDue(db: WorkDb, check: DeliveryCheck, userId: string): Promise<boolean> {
  if ("eventId" in check) {
    const event = await db.event.findFirst({
      where: { id: check.eventId, deletedAt: null, AND: [visibleClient] },
      include: { attendees: true, client: { select: { doNotContact: true } } },
    });
    return Boolean(
      event &&
        event.startsAt.toISOString() === check.startsAt &&
        event.attendees.some((row: { userId: string }) => row.userId === userId) &&
        !(event.type === "FOLLOW_UP" && event.client?.doNotContact),
    );
  }
  if ("taskId" in check) {
    const task = await db.task.findFirst({
      where: { id: check.taskId, deletedAt: null, assigneeId: userId, column: { terminal: false }, AND: [visibleClient] },
    });
    return task?.dueAt?.toISOString() === check.at;
  }
  const client = await db.client.findFirst({
    where: { id: check.clientId, deletedAt: null, doNotContact: false, ownerId: userId, stage: { notIn: ["WON", "LOST"] } },
  });
  return client?.nextActionAt?.toISOString() === check.at;
}

export async function deliverEmails(db: WorkDb, transport: EmailTransport | null, appUrl: string, now = new Date()) {
  const jobs = await db.job.findMany({
    where: { type: "email", state: "PENDING", dueAt: { lte: now } },
    orderBy: { dueAt: "asc" },
    take: 50,
  });
  const summary = { sent: 0, skipped: 0, failed: 0 };
  for (const job of jobs) {
    // Claim by pushing dueAt forward; a concurrent runner matches zero rows.
    const claim = await db.job.updateMany({
      where: { id: job.id, state: "PENDING", attempts: job.attempts, dueAt: job.dueAt },
      data: { dueAt: new Date(now.getTime() + 10 * 60_000) },
    });
    if (claim.count !== 1) continue;
    const payload = job.payload as { userId: string; kind: string; href: string; check: DeliveryCheck | null };
    const user = await db.user.findFirst({ where: { id: payload.userId, state: "ACTIVE" }, include: { notificationPref: true } });
    let skip: string | null = null;
    if (!transport) skip = "Email delivery is not configured.";
    else if (!user || !user.notificationPref?.email) skip = "Recipient is inactive or has email turned off.";
    else if (payload.check && !(await isStillDue(db, payload.check, user.id))) {
      skip = "The record was cancelled, completed or changed after this reminder was queued.";
    }
    if (skip) {
      await db.job.update({ where: { id: job.id }, data: { state: "SKIPPED", lastError: skip } });
      summary.skipped += 1;
      continue;
    }
    try {
      const { studioName: studio } = await getGeneral(db);
      // Deliberately contains no client names or note content.
      await transport!({
        to: user.email,
        subject: `${studio} ${payload.kind}`,
        text: `You have a new ${payload.kind} in ${studio}:\n${new URL(payload.href, appUrl).toString()}`,
        idempotencyKey: job.dedupeKey,
      });
      await db.job.update({ where: { id: job.id }, data: { state: "DONE", attempts: { increment: 1 }, lastError: null } });
      summary.sent += 1;
    } catch (error) {
      const attempts = job.attempts + 1;
      await db.job.update({
        where: { id: job.id },
        data: {
          attempts,
          state: attempts >= MAX_EMAIL_ATTEMPTS ? "FAILED" : "PENDING",
          dueAt: new Date(now.getTime() + 2 ** attempts * 60_000),
          lastError: (error instanceof Error ? error.message : "Unknown error").slice(0, 500),
        },
      });
      summary.failed += 1;
    }
  }
  return summary;
}

export async function runScheduler(
  db: WorkDb,
  options: { now?: Date; transport?: EmailTransport | null; appUrl?: string } = {},
) {
  const now = options.now ?? new Date();
  const reminders = await queueReminders(db, now);
  const digests = await queueDigests(db, now);
  const leadReminders = await queueLeadReminder(db, now);
  await db.proposal.updateMany({
    where: { status: "SENT", validUntil: { lt: now }, deletedAt: null },
    data: { status: "EXPIRED", version: { increment: 1 } },
  });
  const email = await deliverEmails(db, options.transport ?? null, options.appUrl ?? "http://localhost:3000", now);
  return { reminders, digests, leadReminders, email };
}
