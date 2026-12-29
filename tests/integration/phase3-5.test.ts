import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createInvoice, getInvoice, renderInvoicePdf, sendInvoiceEmail } from "@/server/services/work/invoices";
import { createNote } from "@/server/services/work/notes";
import { createTask, updateTask } from "@/server/services/work/tasks";
import { listCallAudios, saveCallAudio, downloadCallAudio } from "@/server/services/call-audio";
import { syncTasks } from "@/server/services/integrations/google-tasks";
import { completeConsent, createState, type GoogleConfig } from "@/server/services/integrations/oauth";
import type { AttachmentStorage } from "@/server/storage/r2";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;

beforeAll(() => { fx = workFixtures(); });
afterAll(async () => { await fx.cleanup(); });

function memoryStorage(): AttachmentStorage {
  const files = new Map<string, Uint8Array>();
  return {
    async put(key, bytes) { files.set(key, Uint8Array.from(bytes)); },
    async get(key) {
      const bytes = files.get(key);
      if (!bytes) return null;
      return {
        stream: new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(bytes); controller.close(); },
        }),
        size: bytes.byteLength,
      };
    },
    async delete(key) { files.delete(key); },
  };
}

function wavBytes(seconds = 0.2): Uint8Array {
  const rate = 8000;
  const samples = Math.floor(rate * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 1) buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 8000), 44 + i * 2);
  return new Uint8Array(buffer);
}

function fakeGoogleTasks() {
  const remote = new Map<string, { id: string; title?: string; notes?: string; due?: string; status?: string; updated: string }>();
  const state = { inserts: 0, clock: 0 };
  const stamp = () => `2027-01-02T00:00:${String(++state.clock).padStart(2, "0")}Z`;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/token")) return json({ access_token: "access", refresh_token: "refresh" });
    if (url.endsWith("/revoke")) return json({});
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (init?.method === "POST") {
      state.inserts += 1;
      const id = `remote-${state.inserts}`;
      const row = { id, title: String(body.title ?? ""), notes: String(body.notes ?? ""), due: body.due ? String(body.due) : undefined, status: String(body.status ?? "needsAction"), updated: stamp() };
      remote.set(id, row);
      return json(row);
    }
    const path = new URL(url).pathname;
    const base = "/tasks/v1/lists/@default/tasks";
    const id = path.startsWith(`${base}/`) ? path.slice(base.length + 1) : null;
    if (!id) return json({ items: [...remote.values()] });
    const row = remote.get(id);
    if (!row) return json({}, 404);
    if (init?.method === "DELETE") {
      remote.delete(id);
      return new Response(null, { status: 204 });
    }
    if (init?.method === "PATCH") {
      remote.set(id, { ...row, ...body, updated: stamp() });
    }
    return json(remote.get(id));
  };
  const config: GoogleConfig = { clientId: "id", clientSecret: "secret", redirectUri: "http://127.0.0.1/cb", key: "k".repeat(32), fetch: fetcher as typeof fetch };
  return { config, remote, state };
}

describe("general note mentions", () => {
  it("notifies tagged users in-app and supports @all", async () => {
    const author = await fx.user();
    const tagged = await fx.user();
    const client = await fx.client(author.id);
    const note = await createNote(fx.prisma, { userId: author.id }, { body: "Please review", clientId: client.id, mentionUserIds: [tagged.id] });
    expect(note.mentions.map((m: { user: { id: string } }) => m.user.id)).toContain(tagged.id);
    const notice = await fx.prisma.notification.findFirst({ where: { recipientId: tagged.id, dedupeKey: { startsWith: `note-mention:${note.id}` } } });
    expect(notice?.title).toContain("tagged");
    expect(await fx.prisma.notification.count({ where: { recipientId: author.id, dedupeKey: { startsWith: `note-mention:${note.id}` } } })).toBe(0);

    const all = await createNote(fx.prisma, { userId: author.id }, { body: "Everyone", clientId: null, mentionAll: true });
    const allNotice = await fx.prisma.notification.findFirst({ where: { recipientId: tagged.id, dedupeKey: { startsWith: `note-mention:${all.id}` } } });
    expect(allNotice?.title).toContain("@all");
    await fx.prisma.notification.deleteMany({ where: { dedupeKey: { startsWith: `note-mention:${all.id}` } } });
    await fx.prisma.job.deleteMany({ where: { dedupeKey: { startsWith: `note-mention:${all.id}` } } });
  });
});

describe("call recordings", () => {
  it("converts to MP3, records who and when, lists and serves privately", async () => {
    const recorder = await fx.user();
    const client = await fx.client(recorder.id);
    const storage = memoryStorage();
    const saved = await saveCallAudio(fx.prisma, { userId: recorder.id }, { clientId: client.id, bytes: wavBytes(), durationSeconds: 1 }, storage);
    expect(saved.mimeType).toBe("audio/mpeg");
    expect(saved.recordedBy?.id).toBe(recorder.id);
    expect(saved.sizeBytes).toBeGreaterThan(100);
    expect(saved.url).toBe(`/api/call-audio/${saved.id}`);
    expect((await listCallAudios(fx.prisma, { userId: recorder.id }, client.id)).items).toHaveLength(1);
    const download = await downloadCallAudio(fx.prisma, { userId: recorder.id }, saved.id, storage);
    const bytes = new Uint8Array(await new Response(download.stream).arrayBuffer());
    expect(bytes.byteLength).toBe(saved.sizeBytes);
    expect(download.contentType).toBe("audio/mpeg");
    await expect(saveCallAudio(fx.prisma, { userId: recorder.id }, { clientId: client.id, bytes: new Uint8Array() }, storage)).rejects.toMatchObject({ code: "EMPTY_AUDIO" });
  });
});

describe("invoices", () => {
  it("renders a PDF from invoice fields and guards email confirmation/config", async () => {
    const owner = await fx.user();
    const client = await fx.client(owner.id, { contacts: [{ name: "Client Contact", email: "client@example.test" }] });
    const invoice = await createInvoice(fx.prisma, { userId: owner.id }, { clientId: client.id, projectId: null, number: `INV-${Date.now()}`, amount: "12500.50", currency: "INR", dueOn: null, externalUrl: null, note: "Brand sprint" });
    const detail = await getInvoice(fx.prisma, invoice.id);
    expect(detail.recipient?.email).toBe("client@example.test");
    const pdf = new TextDecoder().decode(renderInvoicePdf(detail, "Studio Cannelle"));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain(invoice.number);
    expect(pdf).toContain("INR");
    await expect(sendInvoiceEmail(fx.prisma, { userId: owner.id }, invoice.id, { to: "client@example.test", subject: "Invoice", message: "Please find", confirm: false as unknown as true }, "Studio Cannelle")).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    const key = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    try {
      await expect(sendInvoiceEmail(fx.prisma, { userId: owner.id }, invoice.id, { to: "client@example.test", subject: "Invoice", message: "Please find", confirm: true }, "Studio Cannelle")).rejects.toMatchObject({ code: "EMAIL_NOT_CONFIGURED" });
    } finally {
      if (key !== undefined) process.env.RESEND_API_KEY = key;
      if (from !== undefined) process.env.EMAIL_FROM = from;
    }
    await fx.prisma.invoice.delete({ where: { id: invoice.id } });
  });
});

describe("Google Tasks sync", () => {
  it("pushes once without duplicates and pulls remote edits", async () => {
    const google = fakeGoogleTasks();
    const member = await fx.user();
    const client = await fx.client(member.id);
    const state = await createState(google.config.key, member.id, "tasks");
    await completeConsent(fx.prisma, google.config, { userId: member.id }, "code", state);
    const task = await createTask(fx.prisma, { userId: member.id }, {
      title: `Sync task ${Date.now()}`, clientId: client.id, columnId: "todo", assigneeId: member.id, dueAt: new Date(Date.now() + 86_400_000),
    });
    const first = await syncTasks(fx.prisma, google.config, { userId: member.id });
    expect(first.pushed).toBe(1);
    expect(google.state.inserts).toBe(1);
    expect(google.remote.size).toBe(1);
    const second = await syncTasks(fx.prisma, google.config, { userId: member.id });
    expect(second).toMatchObject({ pushed: 0, pulled: 0 });
    expect(google.state.inserts).toBe(1);

    const [remoteId, remote] = [...google.remote.entries()][0]!;
    google.remote.set(remoteId, { ...remote, title: "Renamed in Google Tasks", updated: "2027-01-02T00:00:59Z" });
    const third = await syncTasks(fx.prisma, google.config, { userId: member.id });
    expect(third.pulled).toBe(1);
    expect((await fx.prisma.task.findUniqueOrThrow({ where: { id: task.id } })).title).toBe("Renamed in Google Tasks");
    const mapping = await fx.prisma.taskSync.findFirstOrThrow({ where: { taskId: task.id, userId: member.id } });
    expect(mapping.externalId).toBe(remoteId);
    await updateTask(fx.prisma, { userId: member.id }, task.id, { expectedVersion: task.version + 1, title: "Edited in CRM" });
  });
});
