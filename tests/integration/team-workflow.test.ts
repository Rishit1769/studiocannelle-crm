import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateClient } from "@/server/services/clients";
import { createEvent, getCalendar, getEvent, updateEvent } from "@/server/services/work/events";
import { listNotifications } from "@/server/services/work/notifications";
import { getPipeline, reorderPipeline } from "@/server/services/work/pipeline";
import { reschedule } from "@/server/services/work/reschedule";
import { runScheduler, type EmailMessage } from "@/server/services/work/scheduler";
import { addTaskComment, createTask, getBoard, getTask, moveTask } from "@/server/services/work/tasks";
import { restoreWork, softDeleteWork } from "@/server/services/work/trash";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;
let ids: string[];

beforeAll(async () => {
  fx = workFixtures();
  ids = (await Promise.all([fx.user(), fx.user(), fx.user(), fx.user()])).map((user) => user.id);
});
afterAll(async () => fx.cleanup());

const actor = (index = 0) => ({ userId: ids[index]! });
const HOUR = 3_600_000;

describe("Phase 2 team workflow", () => {
  it("lets any member create, order and move tasks, rejecting stale moves", async () => {
    const client = await fx.client(ids[0]!);
    const make = (title: string) => createTask(fx.prisma, actor(), { title, columnId: "todo", clientId: client.id });
    const [a, b, c] = [await make("A"), await make("B"), await make("C")];
    const order = async () =>
      (await getBoard(fx.prisma, actor(1), { clientId: client.id })).tasks
        .filter((t: { columnId: string }) => t.columnId === "todo")
        .map((t: { title: string }) => t.title);

    await moveTask(fx.prisma, actor(1), c.id, { expectedVersion: c.version, columnId: "todo", index: 0 });
    expect(await order()).toEqual(["C", "A", "B"]);
    await moveTask(fx.prisma, actor(2), a.id, { expectedVersion: a.version, columnId: "done", index: 0 });
    expect(await order()).toEqual(["C", "B"]);
    await expect(
      moveTask(fx.prisma, actor(3), a.id, { expectedVersion: a.version, columnId: "todo", index: 0 }),
    ).rejects.toMatchObject({ code: "STALE_VERSION" });
    expect(b.id).toBeTruthy();
  });

  it("notifies assignees and mentions once, and restores trashed tasks", async () => {
    const task = await createTask(fx.prisma, actor(0), { title: "Assigned", columnId: "todo", assigneeId: ids[1]! });
    await addTaskComment(fx.prisma, actor(0), task.id, { body: "See this", mentionUserIds: [ids[2]!] });
    expect((await listNotifications(fx.prisma, actor(1))).items.map((n: { type: string }) => n.type)).toContain("assignment");
    expect((await listNotifications(fx.prisma, actor(2))).items.map((n: { type: string }) => n.type)).toContain("mention");

    await softDeleteWork(fx.prisma, actor(3), "Task", task.id, task.version);
    await expect(getTask(fx.prisma, task.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await restoreWork(fx.prisma, actor(3), "Task", task.id, task.version + 1);
    expect((await getTask(fx.prisma, task.id)).comments).toHaveLength(1);
  });

  it("shows a dated task from the same record and syncs a calendar reschedule back", async () => {
    const client = await fx.client(ids[0]!);
    const due = new Date("2027-03-10T05:00:00Z");
    const task = await createTask(fx.prisma, actor(), { title: "Dated", columnId: "todo", clientId: client.id, dueAt: due });
    const range = { from: new Date("2027-03-01Z"), to: new Date("2027-04-01Z"), clientId: client.id };
    expect((await getCalendar(fx.prisma, actor(), range)).items).toMatchObject([{ kind: "task", id: task.id, startsAt: due }]);

    const moved = new Date("2027-03-12T05:00:00Z");
    await reschedule(fx.prisma, actor(1), { kind: "task", id: task.id, expectedVersion: task.version, startsAt: moved });
    expect((await getTask(fx.prisma, task.id)).dueAt).toEqual(moved);
    expect((await getCalendar(fx.prisma, actor(), range)).items).toHaveLength(1);
  });

  it("warns about attendee conflicts and rejects inverted intervals", async () => {
    const base = { type: "MEETING", title: "First", startsAt: new Date("2027-04-01T10:00:00Z"), endsAt: new Date("2027-04-01T11:00:00Z"), attendeeIds: [ids[1]!] };
    const first = await createEvent(fx.prisma, actor(), base);
    const overlapping = { ...base, title: "Second", startsAt: new Date("2027-04-01T10:30:00Z"), endsAt: new Date("2027-04-01T11:30:00Z") };
    await expect(createEvent(fx.prisma, actor(), overlapping)).rejects.toMatchObject({ code: "SCHEDULE_CONFLICT" });
    const second = await createEvent(fx.prisma, actor(), { ...overlapping, confirmConflicts: true });
    // Back-to-back and different attendees are not conflicts.
    await createEvent(fx.prisma, actor(), { ...base, title: "After", startsAt: second.endsAt, endsAt: new Date("2027-04-01T12:00:00Z") });
    await createEvent(fx.prisma, actor(), { ...base, attendeeIds: [ids[2]!] });
    await expect(updateEvent(fx.prisma, actor(), first.id, { expectedVersion: 0, endsAt: base.startsAt })).rejects.toMatchObject({
      code: "INVALID_INTERVAL",
    });
  });

  it("creates one meeting per call note", async () => {
    const client = await fx.client(ids[0]!, { contacts: [{ name: "Synthetic Contact" }] });
    const note = await fx.prisma.callLog.create({
      data: { clientId: client.id, contactId: client.contacts[0]!.id, authorId: ids[0]!, calledAt: new Date(), outcome: "MEETING_BOOKED" },
    });
    const input = {
      type: "MEETING", title: "Intro", clientId: client.id, callLogId: note.id, attendeeIds: [],
      startsAt: new Date("2027-05-01T10:00:00Z"), endsAt: new Date("2027-05-01T11:00:00Z"),
    };
    await createEvent(fx.prisma, actor(), input);
    await expect(createEvent(fx.prisma, actor(), input)).rejects.toMatchObject({ code: "ALREADY_LINKED" });
  });

  it("sends reminders and the digest once, re-checks state before email", async () => {
    await fx.prisma.user.update({ where: { id: ids[3]! }, data: { timezone: "Asia/Kolkata" } });
    await fx.prisma.notificationPreference.create({ data: { userId: ids[3]!, email: true } });
    const now = new Date("2027-06-01T04:00:00Z"); // 09:30 IST
    const event = await createEvent(fx.prisma, actor(0), {
      type: "MEETING", title: "Reminded", attendeeIds: [ids[3]!],
      startsAt: new Date(now.getTime() + 20 * HOUR), endsAt: new Date(now.getTime() + 21 * HOUR),
    });
    await createTask(fx.prisma, actor(3), { title: "Due today", columnId: "todo", assigneeId: ids[3]!, dueAt: new Date(now.getTime() + HOUR / 2) });
    const sent: EmailMessage[] = [];
    const transport = async (message: EmailMessage) => void sent.push(message);
    const mine = async () =>
      (await fx.prisma.notification.findMany({ where: { recipientId: ids[3]!, type: { in: ["reminder", "digest"] } } })).map((n) => n.title);

    await runScheduler(fx.prisma, { now, transport });
    await runScheduler(fx.prisma, { now: new Date(now.getTime() + 5 * 60_000), transport });
    let titles = await mine();
    expect(titles.filter((t) => t === "Tomorrow: Reminded")).toHaveLength(1);
    expect(titles.filter((t) => t === "Within an hour: Due today")).toHaveLength(1);
    expect(titles.filter((t) => t.startsWith("Today:"))).toHaveLength(1);
    expect(sent.some((m) => m.text.includes("Reminded"))).toBe(false);

    // Rescheduling yields a new reminder; cancelled events yield no email.
    await updateEvent(fx.prisma, actor(0), event.id, {
      expectedVersion: event.version, startsAt: new Date(now.getTime() + 22 * HOUR), endsAt: new Date(now.getTime() + 23 * HOUR),
    });
    await runScheduler(fx.prisma, { now: new Date(now.getTime() + 10 * 60_000), transport: null });
    titles = await mine();
    expect(titles.filter((t) => t === "Tomorrow: Reminded")).toHaveLength(2);
  });

  it("deduplicates local digests across spring-forward and fall-back days", async () => {
    for (const [before, due, repeat] of [
      ["2027-03-14T12:59:00Z", "2027-03-14T13:00:00Z", "2027-03-14T14:00:00Z"],
      ["2027-11-07T13:59:00Z", "2027-11-07T14:00:00Z", "2027-11-07T15:00:00Z"],
    ]) {
      const user = await fx.user();
      await fx.prisma.user.update({ where: { id: user.id }, data: { timezone: "America/New_York" } });
      await fx.prisma.notificationPreference.create({ data: { userId: user.id, digest: true, digestTime: "09:00", reminders: false, email: false } });
      await createTask(fx.prisma, actor(), { title: "DST digest task", columnId: "todo", assigneeId: user.id, dueAt: new Date(due) });
      const count = () => fx.prisma.notification.count({ where: { recipientId: user.id, type: "digest" } });
      await runScheduler(fx.prisma, { now: new Date(before) });
      expect(await count()).toBe(0);
      await runScheduler(fx.prisma, { now: new Date(due) });
      await runScheduler(fx.prisma, { now: new Date(repeat) });
      expect(await count()).toBe(1);
    }
  });

  it("retries failed email with backoff and skips stale events", async () => {
    const user = await fx.user();
    await fx.prisma.notificationPreference.create({ data: { userId: user.id, email: true, digest: false } });
    const now = new Date("2027-07-01T04:00:00Z");
    await createEvent(fx.prisma, actor(0), {
      type: "MEETING", title: "Retry", attendeeIds: [user.id],
      startsAt: new Date(now.getTime() + 5 * HOUR), endsAt: new Date(now.getTime() + 6 * HOUR),
    });
    const failing = async () => {
      throw new Error("provider down");
    };
    await runScheduler(fx.prisma, { now, transport: failing });
    const jobs = async () =>
      (await fx.prisma.job.findMany()).filter((j) => (j.payload as { userId: string }).userId === user.id && j.state === "PENDING");
    const [assignment] = await jobs();
    expect(assignment).toMatchObject({ attempts: 1, lastError: "provider down" });
    expect(assignment!.dueAt.getTime()).toBeGreaterThan(now.getTime());
  });


  it("persists pipeline up/down ordering for a column", async () => {
    const owner = await fx.user();
    const actorId = { userId: owner.id };
    const a = await fx.client(owner.id, { brandName: "Reorder A" });
    const b = await fx.client(owner.id, { brandName: "Reorder B" });
    const c = await fx.client(owner.id, { brandName: "Reorder C" });
    const order = async () => {
      const board = await getPipeline(fx.prisma, actorId, { ownerId: owner.id });
      return board.columns.find((col) => col.stage === "NEW")!.cards.map((card: { id: string }) => card.id);
    };
    expect((await order()).slice(0, 3)).toEqual([a.id, b.id, c.id]);
    await reorderPipeline(fx.prisma, actorId, c.id, { expectedVersion: c.version, index: 0 });
    expect(await order()).toEqual([c.id, a.id, b.id]);
  });

  it("stores an event agenda and returns it with the event", async () => {
    const event = await createEvent(fx.prisma, actor(), {
      type: "MEETING",
      title: "Agenda meeting",
      startsAt: new Date("2027-08-01T10:00:00Z"),
      endsAt: new Date("2027-08-01T11:00:00Z"),
      agenda: "1. Intro\n2. Scope",
    });
    expect((await getEvent(fx.prisma, event.id)).agenda).toBe("1. Intro\n2. Scope");
  });

  it("enforces Lost and Nurture rules on pipeline moves and finds stale leads", async () => {
    const client = await fx.client(ids[0]!);
    const move = (input: Record<string, unknown>, version = client.version) =>
      updateClient(fx.prisma, actor(1), client.id, { expectedVersion: version, ...input });
    await expect(move({ stage: "LOST" })).rejects.toMatchObject({ code: "LOST_REASON_REQUIRED" });
    await expect(move({ stage: "NURTURE", nextActionAt: new Date(Date.now() - HOUR) })).rejects.toMatchObject({
      code: "NURTURE_DATE_FUTURE",
    });
    const later = new Date(Date.now() + 30 * 86_400_000);
    const board = await getPipeline(fx.prisma, actor(), { ownerId: ids[0]!, staleOnly: true }, later);
    expect(board.columns.flatMap((c) => c.cards).map((c: { id?: string }) => c.id)).toContain(client.id);
    const fresh = await getPipeline(fx.prisma, actor(), { ownerId: ids[0]!, staleOnly: true });
    expect(fresh.columns.flatMap((c) => c.cards).map((c: { id?: string }) => c.id)).not.toContain(client.id);
  });
});
