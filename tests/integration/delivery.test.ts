import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as enquiryRoute } from "@/app/api/public/enquiry/route";
import { GET as workRoute, POST as workPost } from "@/app/api/work/[...path]/route";
import { draftSummary, getSummary, reviewSummary, type AiConfig } from "@/server/services/ai/summaries";
import { updateClient } from "@/server/services/clients";
import { logGmail } from "@/server/services/integrations/gmail";
import { encrypt, type GoogleConfig } from "@/server/services/integrations/oauth";
import { addClientLink, getOutreach, saveEmailTemplate, removeEmailTemplate, whatsappUrl } from "@/server/services/outreach";
import { createEnquiryLead } from "@/server/services/outreach/enquiry";
import { getCalendar } from "@/server/services/work/events";
import { addMilestone, createProject, getProject, listProjects, updateMilestone, updateProject } from "@/server/services/work/projects";
import { setChecklistItem } from "@/server/services/work/tasks";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;
let userId: string;
const actor = () => ({ userId });

vi.mock("@/server/db", () => ({ getPrismaClient: async () => fx.prisma }));

beforeAll(async () => {
  fx = workFixtures();
  userId = (await fx.user()).id;
});
afterAll(async () => fx.cleanup());

const fakeFetch = (handler: (url: string, init?: RequestInit) => unknown): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) =>
    new Response(JSON.stringify(handler(String(input), init)), { headers: { "content-type": "application/json" } })) as typeof fetch;

describe("projects", () => {
  it("creates exactly one onboarding project for a won deal, even after retries and winning again", async () => {
    let client = await fx.client(userId, { services: [{ key: "brand_identity" }] });
    const win = async (stage: "WON" | "NEW") => {
      client = (await updateClient(fx.prisma, actor(), client.id, {
        expectedVersion: client.version,
        stage,
        ...(stage === "NEW" ? { nextAction: "Again", nextActionAt: new Date(Date.now() + 86_400_000) } : {}),
      })).client;
    };
    await win("WON");
    await expect(updateClient(fx.prisma, actor(), client.id, { expectedVersion: client.version - 1, stage: "WON" })).rejects.toMatchObject({ code: "STALE_VERSION" });
    await win("WON");
    await win("NEW");
    await win("WON");

    const { items } = await listProjects(fx.prisma, { clientId: client.id });
    expect(items).toHaveLength(1);
    expect(items[0].checklist.map((i: { label: string }) => i.label)).toEqual(["Contract", "Advance payment", "Brief", "Assets", "Kickoff"]);
    expect(items[0].services).toHaveLength(1);
    expect(items[0].status).toBe("ONBOARDING");
  });

  it("tracks milestones, progress and deadlines with stale-edit protection", async () => {
    const client = await fx.client(userId);
    const deadline = new Date(Date.now() + 5 * 86_400_000);
    const project = await createProject(fx.prisma, actor(), { clientId: client.id, name: "Site", ownerId: userId, deadline, serviceIds: [] });
    const milestone = await addMilestone(fx.prisma, actor(), project.id, { title: "Wireframes", dueAt: deadline });
    await updateMilestone(fx.prisma, actor(), milestone.id, { expectedVersion: 0, state: "DONE" });
    await expect(updateMilestone(fx.prisma, actor(), milestone.id, { expectedVersion: 0, state: "PENDING" })).rejects.toMatchObject({ status: 409 });
    expect((await getProject(fx.prisma, project.id)).progress).toEqual({ done: 1, total: 1, percent: 100 });

    const feed = await getCalendar(fx.prisma, actor(), { from: new Date(), to: new Date(Date.now() + 10 * 86_400_000), clientId: client.id });
    expect(feed.items.map((i: { kind: string }) => i.kind)).toEqual(expect.arrayContaining(["project", "milestone"]));

    await updateProject(fx.prisma, actor(), project.id, { expectedVersion: 0, status: "ACTIVE" });
    await expect(updateProject(fx.prisma, actor(), project.id, { expectedVersion: 0, status: "ON_HOLD" })).rejects.toMatchObject({ status: 409 });
    await expect(setChecklistItem(fx.prisma, actor(), "missing", true)).rejects.toMatchObject({ status: 404 });
  });
});

describe("outreach", () => {
  it("builds mail and WhatsApp links, and none at all for do-not-contact clients", async () => {
    const client = await fx.client(userId, { contacts: [{ name: "Asha", email: "asha@example.test", phone: "98765 43210" }] });
    const template = await saveEmailTemplate(fx.prisma, actor(), null, { name: `Hello ${randomUUID()}`, subject: "For {{brand}}", body: "Hi {{contact}}" });
    await addClientLink(fx.prisma, actor(), client.id, { label: "Drive", url: "https://example.test/folder" });
    const open = await getOutreach(fx.prisma, actor(), client.id);
    expect(open.contacts[0]!.whatsapp).toBe("https://wa.me/919876543210");
    expect(open.contacts[0]!.emails.find((e: { templateId: string }) => e.templateId === template.id)!.href).toContain("body=Hi%20Asha");
    expect(open.links).toHaveLength(1);

    await updateClient(fx.prisma, actor(), client.id, { expectedVersion: client.version, doNotContact: true, doNotContactReason: "Asked", doNotContactConfirmed: true });
    expect((await getOutreach(fx.prisma, actor(), client.id)).contacts).toEqual([]);
    await removeEmailTemplate(fx.prisma, actor(), template.id);
    expect(whatsappUrl("12345")).toBeNull();
  });

  it("logs Gmail metadata once and never requests message bodies", async () => {
    const client = await fx.client(userId, { contacts: [{ name: "Ravi", email: "ravi@example.test" }] });
    const config: GoogleConfig = { clientId: "id", clientSecret: "s", key: "k".repeat(32), redirectUri: "http://localhost/cb", fetch: fetch };
    await fx.prisma.integrationConnection.create({ data: { userId, provider: "gmail", secret: await encrypt(config.key, "refresh"), scopes: "gmail.readonly" } });
    const urls: string[] = [];
    config.fetch = fakeFetch((url) => {
      urls.push(url);
      if (url.includes("/token")) return { access_token: "a" };
      if (url.includes("messages?")) return { messages: [{ id: "m1" }] };
      return { internalDate: String(Date.now()), payload: { headers: [{ name: "Subject", value: "Quote" }, { name: "From", value: "ravi@example.test" }] } };
    });
    expect(await logGmail(fx.prisma, config, actor(), client.id)).toEqual({ added: 1 });
    expect(await logGmail(fx.prisma, config, actor(), client.id)).toEqual({ added: 0 });
    expect(urls.filter((u) => u.includes("/messages/m1")).every((u) => u.includes("format=metadata"))).toBe(true);
    expect((await getOutreach(fx.prisma, actor(), client.id)).emails[0]).toMatchObject({ subject: "Quote" });
    await fx.prisma.integrationConnection.deleteMany({ where: { userId } });
  });
});

describe("website enquiries", () => {
  const post = (token: string | null, body: unknown) =>
    enquiryRoute(new Request("http://localhost/api/public/enquiry", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": `test-${randomUUID()}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }));

  it("is absent unless configured and refuses a wrong token", async () => {
    delete process.env.ENQUIRY_FORM_TOKEN;
    expect((await post("anything", {})).status).toBe(404);
    process.env.ENQUIRY_FORM_TOKEN = "t".repeat(32);
    expect((await post(null, { name: "A", email: "a@example.test" })).status).toBe(401);
    expect((await post("x".repeat(32), { name: "A", email: "a@example.test" })).status).toBe(401);
    delete process.env.ENQUIRY_FORM_TOKEN;
  });

  it("creates a lead with a follow-up", async () => {
    const before = new Date();
    const lead = await createEnquiryLead(fx.prisma, { name: "Meera", brand: `Enquiry ${randomUUID()}`, email: "meera@example.test", message: "Need a logo" });
    try {
      expect(lead).toMatchObject({ source: "Website", stage: "NEW", nextAction: "Respond to website enquiry" });
      expect(new Date(lead.nextActionAt!).getTime()).toBeGreaterThan(before.getTime());
    } finally {
      await fx.prisma.stageHistory.deleteMany({ where: { clientId: lead.id } });
      await fx.prisma.client.update({ where: { id: lead.id }, data: { primaryContactId: null } });
      await fx.prisma.contact.deleteMany({ where: { clientId: lead.id } });
      await fx.prisma.notification.deleteMany({ where: { href: `/clients/${lead.id}` } });
      await fx.prisma.client.delete({ where: { id: lead.id } });
    }
  });
});

describe("AI call summaries", () => {
  it("is off by default, produces only drafts and needs a person to approve", async () => {
    const client = await fx.client(userId, { contacts: [{ name: "Contact" }] });
    const call = await fx.prisma.callLog.create({
      data: { clientId: client.id, contactId: client.contacts[0]!.id, authorId: userId, calledAt: new Date(), outcome: "INTERESTED", discussion: "Wants a rebrand" },
    });
    await expect(draftSummary(fx.prisma, null, actor(), call.id)).rejects.toMatchObject({ code: "NOT_CONFIGURED" });

    let sent = "";
    const config: AiConfig = {
      apiKey: "test-key",
      model: "claude-opus-5-6",
      fetch: fakeFetch((_url, init) => {
        sent = String(init?.body);
        return { id: "msg", type: "message", role: "assistant", model: "claude-opus-5-6", stop_reason: "end_turn", content: [{ type: "text", text: "Rebrand enquiry." }], usage: { input_tokens: 1, output_tokens: 1 } };
      }),
    };
    const draft = await draftSummary(fx.prisma, config, actor(), call.id);
    expect(draft).toMatchObject({ body: "Rebrand enquiry.", reviewedAt: null });
    expect(JSON.parse(sent)).toMatchObject({ model: "claude-opus-5-6", fallbacks: "default" });
    expect(sent).toContain("Wants a rebrand");

    await reviewSummary(fx.prisma, actor(), call.id, "Edited by a person.");
    expect((await getSummary(fx.prisma, config, call.id)).draft).toMatchObject({ body: "Edited by a person.", reviewedById: userId });
    await expect(draftSummary(fx.prisma, config, actor(), call.id)).rejects.toMatchObject({ code: "ALREADY_REVIEWED" });
  });
});

describe("authorization", () => {
  it("refuses signed-out reads and writes on the work API", async () => {
    for (const path of [["projects"], ["outreach", "x"], ["email-templates"], ["summaries", "x"], ["reports"], ["exports", "projects"]]) {
      const response = await workRoute(new Request(`http://localhost/api/work/${path.join("/")}`), { params: Promise.resolve({ path }) });
      expect(response.status, path.join("/")).toBe(401);
    }
    const response = await workPost(
      new Request("http://localhost/api/work/projects", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" }),
      { params: Promise.resolve({ path: ["projects"] }) },
    );
    expect(response.status).toBe(403);
  });
});
