import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as webpush from "web-push";
import { publishCallNote } from "@/server/services/calls";
import { publishCallNoteSchema } from "@/lib/validation/calls";
import { createNote } from "@/server/services/work/notes";
import { deliverPush, runScheduler, webPushTransport, type PushMessage } from "@/server/services/work/scheduler";
import { subscribePush, unsubscribePush, webPushConfig } from "@/server/services/work/push";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;

beforeAll(() => { fx = workFixtures(); });
afterAll(async () => { await fx.cleanup(); });

const endpoint = (suffix: string) => `https://push.example.test/${suffix}`;

async function subscribe(userId: string, suffix: string) {
  return subscribePush(fx.prisma, { userId }, {
    endpoint: endpoint(suffix),
    keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
    expirationTime: null,
    userAgent: "Synthetic Browser",
  });
}

describe("server-side Web Push", () => {
  it("queues and delivers push for note tags, new call logs, follow-ups and the 7-day reminder", async () => {
    const author = await fx.user({ name: "Synthetic Author" });
    const tagged = await fx.user({ name: "Synthetic Tagged" });
    const viewer = await fx.user({ name: "Synthetic Viewer" });
    await subscribe(tagged.id, "tagged");
    await subscribe(viewer.id, "viewer");
    await subscribe(author.id, "author");
    const client = await fx.client(author.id);
    const contact = await fx.prisma.contact.create({
      data: { clientId: client.id, name: "Synthetic Contact", phone: "+91 90000 00000", normalizedPhone: "919000000000" },
    });
    const delivered: PushMessage[] = [];
    const transport = async (message: PushMessage) => { delivered.push(message); };

    const note = await createNote(fx.prisma, { userId: author.id }, { body: "Review the brief", clientId: client.id, mentionUserIds: [tagged.id] });
    const noteJob = await fx.prisma.job.findFirst({ where: { type: "push", dedupeKey: `note-mention:${note.id}:${tagged.id}:push` } });
    expect(noteJob).not.toBeNull();
    await deliverPush(fx.prisma, transport);
    const tagMessage = delivered.find((message) => message.subscription.endpoint === endpoint("tagged") && message.payload.title === "You were tagged in a general note");
    expect(tagMessage?.payload).toMatchObject({
      body: "You were tagged in a note.",
      title: "You were tagged in a general note",
    });

    delivered.length = 0;
    const published = await publishCallNote(fx.prisma, { userId: author.id }, publishCallNoteSchema.parse({
      clientId: client.id,
      contactId: contact.id,
      expectedClientVersion: client.version,
      calledAt: new Date().toISOString(),
      outcome: "INTERESTED",
      discussion: "Discussed the new project.",
      needs: "Brand work",
      objections: "None",
      nextAction: "Send proposal",
      nextActionAt: new Date(Date.now() + 3_600_000).toISOString(),
    }));
    const callJobs = await fx.prisma.job.findMany({ where: { type: "push" } });
    expect(callJobs.some((job: { payload: unknown }) => (job.payload as { title: string }).title === `New call log recorded: ${client.brandName}`)).toBe(true);
    await deliverPush(fx.prisma, transport);
    expect(delivered.some((message) => message.payload.title === `New call log recorded: ${client.brandName}`)).toBe(true);
    expect(published.note.id).toBeTruthy();

    delivered.length = 0;
    const now = new Date();
    const followupClient = await fx.client(author.id, {
      nextActionAt: new Date(now.getTime() + 30 * 60_000),
      nextAction: "Call back",
    });
    await runScheduler(fx.prisma, { now, transport: async () => undefined, pushTransport: transport });
    const titles = delivered.map((message) => message.payload.title);
    expect(titles.some((title) => title.includes("Follow up with") && title.includes(followupClient.brandName))).toBe(true);
    expect(titles.some((title) => title.includes("Add new leads"))).toBe(true);
    const leadMessage = delivered.find((message) => message.payload.title.includes("Add new leads"));
    expect(leadMessage?.payload.url).toBe("/clients/new");
  });

  it("drops expired subscriptions and reports skipped jobs", async () => {
    const user = await fx.user();
    await subscribe(user.id, "expired");
    await fx.prisma.notification.create({
      data: { recipientId: user.id, type: "system", title: "Test", href: "/", dedupeKey: `expired-${user.id}` },
    });
    await fx.prisma.job.create({
      data: {
        type: "push",
        dedupeKey: `expired-job-${user.id}`,
        dueAt: new Date(Date.now() - 1000),
        payload: { userId: user.id, title: "Expired test", kind: "system", href: "/", check: null },
      },
    });
    const summary = await deliverPush(fx.prisma, async () => {
      throw Object.assign(new Error("Gone"), { statusCode: 410 });
    });
    expect(summary.skipped).toBeGreaterThanOrEqual(1);
    expect(await fx.prisma.pushSubscription.count({ where: { userId: user.id } })).toBe(0);
    const job = await fx.prisma.job.findFirst({ where: { dedupeKey: `expired-job-${user.id}` } });
    expect(job?.state).toBe("SKIPPED");
  });

  it("only enables real Web Push when all VAPID settings are present", async () => {
    expect(webPushConfig({})).toBeNull();
    expect(webPushTransport(null)).toBeNull();
    const keys = webpush.generateVAPIDKeys();
    const config = { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: "mailto:test@example.test" };
    expect(webPushConfig({ WEB_PUSH_VAPID_PUBLIC_KEY: keys.publicKey, WEB_PUSH_VAPID_PRIVATE_KEY: keys.privateKey, WEB_PUSH_SUBJECT: "mailto:test@example.test" })).toEqual(config);
    expect(webPushTransport(config)).not.toBeNull();
    const user = await fx.user();
    const added = await subscribe(user.id, "remove-me");
    expect(added.subscribed).toBe(true);
    expect((await unsubscribePush(fx.prisma, { userId: user.id }, endpoint("remove-me"))).removed).toBe(1);
    await expect(subscribePush(fx.prisma, { userId: user.id }, { endpoint: "http://not-https.example.test/1", keys: { p256dh: "x", auth: "y" } })).rejects.toMatchObject({ code: "INVALID_SUBSCRIPTION" });
  });
});
