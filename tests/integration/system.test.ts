import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateClient } from "@/server/services/clients";
import { savePreferences } from "@/server/services/work/notifications";
import { reschedule } from "@/server/services/work/reschedule";
import { deliverEmails, MAX_EMAIL_ATTEMPTS, runScheduler, type EmailMessage } from "@/server/services/work/scheduler";
import { listActivity, listFailedJobs, retryJob } from "@/server/services/work/system";
import { createTask, updateTask } from "@/server/services/work/tasks";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;
let userId: string;
let email: string;
const HOUR = 3_600_000;
const actor = () => ({ userId });
const optedIn = { inApp: true, email: true, reminders: true, digest: false, digestTime: "09:00" };

beforeAll(async () => {
  fx = workFixtures();
  const user = await fx.user();
  userId = user.id;
  email = user.email;
  await savePreferences(fx.prisma, actor(), optedIn);
});
afterAll(async () => fx.cleanup());

/** Queues without sending, then returns the messages a later delivery produces for this user. */
async function deliver(now: Date) {
  const sent: EmailMessage[] = [];
  for (let batch = 0; batch < 20; batch += 1) {
    const result = await deliverEmails(fx.prisma, async (message) => void sent.push(message), "http://localhost:3000", now);
    if (result.sent + result.skipped + result.failed === 0) break;
  }
  return sent.filter((message) => message.to === email && message.subject.endsWith(" reminder"));
}

const queuedFor = async () =>
  (await fx.prisma.job.findMany({ where: { type: "email" } })).filter(
    (job: { payload: unknown }) => {
      const payload = job.payload as { userId: string; kind?: string };
      return payload.userId === userId && payload.kind === "reminder";
    },
  );

async function queueWithoutSending(now: Date) {
  // A failing transport leaves every job pending with a short back-off.
  await runScheduler(fx.prisma, { now, transport: async () => Promise.reject(new Error("offline")) });
}

describe("reminders are re-checked before delivery", () => {
  it("drops a task reminder once the task is rescheduled, and a follow-up reminder once it moves", async () => {
    const now = new Date();
    const client = await fx.client(userId, { nextActionAt: new Date(now.getTime() + 5 * HOUR) });
    const task = await createTask(fx.prisma, actor(), {
      title: "Due soon", columnId: "todo", assigneeId: userId, dueAt: new Date(now.getTime() + 5 * HOUR),
    });
    await queueWithoutSending(now);
    expect((await queuedFor()).length).toBe(2);

    await updateTask(fx.prisma, actor(), task.id, { expectedVersion: task.version, dueAt: new Date(now.getTime() + 90 * HOUR) });
    await updateClient(fx.prisma, actor(), client.id, { expectedVersion: client.version, nextActionAt: new Date(now.getTime() + 80 * HOUR) });

    expect(await deliver(new Date(now.getTime() + HOUR))).toEqual([]);
    expect((await queuedFor()).map((job: { state: string }) => job.state)).toEqual(["SKIPPED", "SKIPPED"]);
  });

  it("still sends a reminder whose record is unchanged", async () => {
    const now = new Date();
    await createTask(fx.prisma, actor(), {
      title: "Still due", columnId: "todo", assigneeId: userId, dueAt: new Date(now.getTime() + 6 * HOUR),
    });
    await queueWithoutSending(now);
    expect(await deliver(new Date(now.getTime() + HOUR))).toHaveLength(1);
  });
});

describe("failed jobs and audit history", () => {
  it("lists a job that gave up, retries it once, and records the retry", async () => {
    const job = await fx.prisma.job.create({
      data: {
        type: "email", dedupeKey: `system-test:${userId}`, dueAt: new Date(), state: "FAILED",
        attempts: MAX_EMAIL_ATTEMPTS, lastError: "Email provider returned 500.",
        payload: { userId, kind: "reminder", href: "/", check: null },
      },
    });
    const failed = await listFailedJobs(fx.prisma, actor());
    const row = failed.items.find((item: { id: string }) => item.id === job.id);
    expect(row).toMatchObject({ attempts: MAX_EMAIL_ATTEMPTS, lastError: "Email provider returned 500." });
    expect(row).not.toHaveProperty("payload");

    await retryJob(fx.prisma, actor(), job.id);
    await expect(retryJob(fx.prisma, actor(), job.id)).rejects.toMatchObject({ code: "NOT_FOUND" });

    const activity = await listActivity(fx.prisma, actor(), { actorId: userId, entityType: "Job" });
    expect(activity.items.map((item: { action: string }) => item.action)).toEqual(["job.retried"]);
    expect(activity.items[0]).not.toHaveProperty("metadata");
    expect(activity.entityTypes).toContain("Job");
  });
});

describe("calendar moves respect Trash", () => {
  it("refuses to move a project or milestone that is hidden", async () => {
    const client = await fx.client(userId);
    const project = await fx.prisma.project.create({ data: { clientId: client.id, name: "Hidden", ownerId: userId } });
    const milestone = await fx.prisma.milestone.create({ data: { projectId: project.id, title: "Hidden step" } });
    await fx.prisma.project.update({ where: { id: project.id }, data: { deletedAt: new Date() } });
    const startsAt = new Date("2027-06-01T10:00:00Z");
    for (const target of [{ kind: "project" as const, id: project.id }, { kind: "milestone" as const, id: milestone.id }]) {
      await expect(reschedule(fx.prisma, actor(), { ...target, expectedVersion: 0, startsAt })).rejects.toMatchObject({
        code: "STALE_VERSION",
      });
    }
  });
});
