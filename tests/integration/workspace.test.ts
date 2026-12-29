import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import { issueSession } from "@/server/auth/session";
import { sessionCookieName, shouldUseSecureCookie } from "@/server/auth/config";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import {
  WORKSPACE_PLAYBOOK_KEY,
  getHomeOverview,
  updateUserTimezone,
} from "@/server/services/workspace";
import { GET as searchGet } from "@/app/api/search/route";
import {
  GET as settingsGet,
  PATCH as settingsPatch,
} from "@/app/api/settings/route";
import { PATCH as timezonePatch } from "@/app/api/settings/timezone/route";
import { deleteDeliveryRows } from "./helpers/delivery-cleanup";

vi.mock("@/server/db", () => ({
  getPrismaClient: async () =>
    (globalThis as { __workspaceTestPrisma?: unknown }).__workspaceTestPrisma,
  resolveRuntimeDatabaseUrl: async () => "",
  createPrismaClient: () => {
    throw new Error("Runtime Prisma client is not used in integration tests.");
  },
}));

const TEST_SECRET = "test-only-workspace-secret-0123456789abcdef0123456789abcdef";

let databaseUrl: string;
let prisma: NodePrismaClient;
let existingPlaybook: {
  value: unknown;
  version: number;
  updatedById: string | null;
} | null = null;

const userIds = new Set<string>();
const clientIds = new Set<string>();
const contactIds = new Set<string>();
const callLogIds = new Set<string>();
const draftIds = new Set<string>();

async function makeUser(
  label: string,
  overrides: {
    state?: "ACTIVE" | "PENDING" | "INACTIVE";
    timezone?: string;
    passwordHash?: string | null;
  } = {},
) {
  const user = await prisma.user.create({
    data: {
      email: `it-workspace-${label}-${randomUUID()}@example.test`,
      name: `Synthetic Workspace ${label}`,
      role: "ADMIN",
      state: overrides.state ?? "ACTIVE",
      timezone: overrides.timezone ?? "Asia/Kolkata",
      passwordHash: overrides.passwordHash ?? null,
    },
  });
  userIds.add(user.id);
  return user;
}

async function makeClient(
  ownerId: string,
  brandName: string,
  overrides: Record<string, unknown> = {},
) {
  const client = await prisma.client.create({
    data: {
      clientCode: `WL-${randomUUID().slice(0, 8).toUpperCase()}`,
      brandName,
      normalizedBrandName: brandName.trim().toLowerCase(),
      ownerId,
      stage: "NEW",
      priority: "WARM",
      ...overrides,
    },
  });
  clientIds.add(client.id);
  return client;
}

async function makeContact(
  clientId: string,
  name: string,
  overrides: {
    email?: string | null;
    phone?: string | null;
    deletedAt?: Date | null;
  } = {},
) {
  const email = overrides.email ?? null;
  const phone = overrides.phone ?? null;
  const contact = await prisma.contact.create({
    data: {
      clientId,
      name,
      email,
      normalizedEmail: email ? email.trim().toLowerCase() : null,
      phone,
      normalizedPhone: phone ? phone.replace(/\D/g, "") : null,
      deletedAt: overrides.deletedAt ?? null,
    },
  });
  contactIds.add(contact.id);
  return contact;
}

async function makeCallLog(
  clientId: string,
  contactId: string,
  authorId: string,
  overrides: Record<string, unknown> = {},
) {
  const callLog = await prisma.callLog.create({
    data: {
      clientId,
      contactId,
      authorId,
      calledAt: new Date("2026-12-20T10:00:00.000Z"),
      outcome: "INTERESTED",
      discussion: "Synthetic discussion",
      ...overrides,
    },
  });
  callLogIds.add(callLog.id);
  return callLog;
}

async function cleanupAll() {
  const users = [...userIds];
  const clients = [...clientIds];
  const contacts = [...contactIds];
  const calls = [...callLogIds];

  if (calls.length > 0 || users.length > 0) {
    await prisma.comment.deleteMany({
      where: { OR: [{ callLogId: { in: calls } }, { authorId: { in: users } }] },
    });
    await prisma.noteRead.deleteMany({
      where: { OR: [{ callLogId: { in: calls } }, { userId: { in: users } }] },
    });
  }
  if (draftIds.size > 0 || clients.length > 0 || users.length > 0) {
    await prisma.callDraft.deleteMany({
      where: { OR: [{ clientId: { in: clients } }, { authorId: { in: users } }] },
    });
    draftIds.clear();
  }
  if (calls.length > 0 || clients.length > 0 || users.length > 0) {
    await prisma.callLog.deleteMany({
      where: { OR: [{ clientId: { in: clients } }, { authorId: { in: users } }] },
    });
  }
  if (clients.length > 0) {
    await prisma.stageHistory.deleteMany({ where: { clientId: { in: clients } } });
    await prisma.clientService.deleteMany({ where: { clientId: { in: clients } } });
    await prisma.contact.deleteMany({ where: { clientId: { in: clients } } });
    await deleteDeliveryRows(prisma, clients);
    await prisma.client.deleteMany({ where: { id: { in: clients } } });
  }
  const activityEntityIds = [...clients, ...contacts, ...calls, ...users, WORKSPACE_PLAYBOOK_KEY];
  if (users.length > 0 || activityEntityIds.length > 0) {
    await prisma.activityLog.deleteMany({
      where: { OR: [{ actorId: { in: users } }, { entityId: { in: activityEntityIds } }] },
    });
  }
  await prisma.workspaceSetting.deleteMany({ where: { key: WORKSPACE_PLAYBOOK_KEY } });
  if (existingPlaybook) {
    await prisma.workspaceSetting.create({
      data: {
        key: WORKSPACE_PLAYBOOK_KEY,
        value: existingPlaybook.value as never,
        version: existingPlaybook.version,
        updatedById: existingPlaybook.updatedById ?? undefined,
      },
    });
  }
  if (users.length > 0) {
    await prisma.session.deleteMany({ where: { userId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  }
  userIds.clear();
  clientIds.clear();
  contactIds.clear();
  callLogIds.clear();
}

beforeAll(async () => {
  process.env.AUTH_SECRET = TEST_SECRET;
  databaseUrl = getTestDatabaseUrl();
  runTestMigrations(databaseUrl);
  prisma = createNodePrismaClient(databaseUrl);
  (globalThis as { __workspaceTestPrisma?: unknown }).__workspaceTestPrisma = prisma;
  const existing = await prisma.workspaceSetting.findUnique({
    where: { key: WORKSPACE_PLAYBOOK_KEY },
    select: { value: true, version: true, updatedById: true },
  });
  existingPlaybook = existing
    ? { value: existing.value, version: existing.version, updatedById: existing.updatedById }
    : null;
});

afterEach(async () => {
  await cleanupAll();
});

afterAll(async () => {
  await cleanupAll();
  if (prisma) await prisma.$disconnect();
});

async function cookieFor(userId: string) {
  const name = sessionCookieName(shouldUseSecureCookie());
  const session = await issueSession(prisma, { userId, secret: TEST_SECRET, salt: name });
  return `${name}=${session.token}`;
}

function apiRequest(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    origin?: string;
    contentType?: string | null;
    rawBody?: string;
  } = {},
): Request {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  const method = options.method ?? "GET";
  if (method !== "GET") {
    headers.origin = options.origin ?? "http://localhost:3000";
    if (options.contentType !== null) {
      headers["content-type"] = options.contentType ?? "application/json";
    }
  }
  let body: string | undefined;
  if (options.rawBody !== undefined) body = options.rawBody;
  else if (options.body !== undefined) body = JSON.stringify(options.body);
  return new Request(`http://localhost:3000${path}`, { method, headers, body });
}

function searchRequest(query: string, cookie?: string) {
  const params = new URLSearchParams({ q: query });
  return apiRequest(`/api/search?${params.toString()}`, { cookie });
}

describe("workspace global search API", () => {
  it("requires authentication and never exposes deleted records, drafts or markup", async () => {
    const user = await makeUser("search");
    const client = await makeClient(user.id, "Saffron & Co");
    const contact = await makeContact(client.id, "Meera Kapoor", {
      email: "meera@saffron.test",
      phone: "+91 98765 43210",
    });
    const note = await makeCallLog(client.id, contact.id, user.id, {
      discussion: "Discussed <b>secretproject</b> launch plan",
      calledAt: new Date("2026-12-20T10:00:00.000Z"),
    });
    await makeCallLog(client.id, contact.id, user.id, {
      discussion: "secretproject deleted note",
      deletedAt: new Date("2026-12-21T10:00:00.000Z"),
    });
    const hiddenContact = await makeContact(client.id, "Meera Hidden", {
      email: "hidden@saffron.test",
      deletedAt: new Date("2026-12-21T10:00:00.000Z"),
    });
    const deletedClient = await makeClient(user.id, "Saffron Ghost", {
      deletedAt: new Date("2026-12-21T10:00:00.000Z"),
    });
    const deletedContact = await makeContact(deletedClient.id, "Ghost Contact");
    await makeCallLog(deletedClient.id, deletedContact.id, user.id, {
      discussion: "secretproject on deleted client",
    });
    const draft = await prisma.callDraft.create({
      data: {
        authorId: user.id,
        clientId: client.id,
        payload: { discussion: "secretproject private draft" },
      },
    });
    draftIds.add(draft.id);

    const unauthenticated = await searchGet(searchRequest("saffron"));
    expect(unauthenticated.status).toBe(401);

    const cookie = await cookieFor(user.id);
    const brandResponse = await searchGet(searchRequest("saffron", cookie));
    expect(brandResponse.status).toBe(200);
    expect(brandResponse.headers.get("cache-control")).toBe("no-store, max-age=0");
    const brandBody = (await brandResponse.json()) as {
      results: Array<{ id: string; type: string; href: string; title: string }>;
      counts: { clients: number; calls: number; total: number };
    };
    expect(brandBody.results.map((result) => result.id)).toEqual([client.id]);
    expect(brandBody.results[0]).toMatchObject({
      type: "client",
      title: "Saffron & Co",
      href: `/clients/${client.id}`,
    });
    expect(brandBody.counts).toEqual({ clients: 1, calls: 0, total: 1 });

    for (const query of ["meera", "98765", "meera@saffron.test", client.clientCode]) {
      const response = await searchGet(searchRequest(query, cookie));
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        results: Array<{ id: string; type: string; title: string; snippet: string | null }>;
      };
      expect(body.results.some((result) => result.id === client.id && result.type === "client")).toBe(
        true,
      );
      expect(
        body.results.some((result) => result.id === hiddenContact.id || result.title.includes("Ghost")),
      ).toBe(false);
    }

    const contactResponse = await searchGet(searchRequest("meera", cookie));
    const contactBody = (await contactResponse.json()) as {
      results: Array<{ id: string; snippet: string | null }>;
    };
    const contactResult = contactBody.results.find((result) => result.id === client.id);
    expect(contactResult?.snippet).toContain("Meera Kapoor");
    expect(contactResult?.snippet).toContain("meera@saffron.test");

    const noteResponse = await searchGet(searchRequest("secretproject", cookie));
    expect(noteResponse.status).toBe(200);
    const noteBody = (await noteResponse.json()) as {
      results: Array<{
        id: string;
        type: string;
        href: string;
        snippet: string | null;
        title: string;
      }>;
    };
    expect(noteBody.results).toHaveLength(1);
    expect(noteBody.results[0]).toMatchObject({
      id: note.id,
      type: "call",
      href: `/calls/${note.id}`,
    });
    expect(noteBody.results[0].snippet).toContain("secretproject");
    expect(noteBody.results[0].snippet).not.toContain("<");
    expect(noteBody.results[0].snippet).not.toContain("deleted");
    expect(noteBody.results[0].snippet).not.toContain("draft");

    const tooShort = await searchGet(searchRequest("a", cookie));
    expect(tooShort.status).toBe(400);
    const tooLong = await searchGet(searchRequest("x".repeat(101), cookie));
    expect(tooLong.status).toBe(400);
  });

  it("caps results per category and reports truncation", async () => {
    const user = await makeUser("search-cap");
    const contact = await makeContact((await makeClient(user.id, "Container Hub")).id, "Cap Contact");
    const callClientId = [...clientIds].at(-1) as string;
    for (let index = 1; index <= 12; index += 1) {
      await makeClient(user.id, `Zephyr Client ${String(index).padStart(2, "0")}`);
      await makeCallLog(callClientId, contact.id, user.id, {
        discussion: `Quokka note ${String(index).padStart(2, "0")}`,
      });
    }
    const cookie = await cookieFor(user.id);

    const clientResponse = await searchGet(searchRequest("Zephyr", cookie));
    expect(clientResponse.status).toBe(200);
    const clientBody = (await clientResponse.json()) as {
      results: unknown[];
      counts: { clients: number; calls: number; total: number };
      truncated: boolean;
    };
    expect(clientBody.results).toHaveLength(10);
    expect(clientBody.counts).toEqual({ clients: 10, calls: 0, total: 10 });
    expect(clientBody.truncated).toBe(true);

    const callResponse = await searchGet(searchRequest("Quokka", cookie));
    const callBody = (await callResponse.json()) as {
      results: unknown[];
      counts: { clients: number; calls: number; total: number };
      truncated: boolean;
    };
    expect(callBody.results).toHaveLength(10);
    expect(callBody.counts).toEqual({ clients: 0, calls: 10, total: 10 });
    expect(callBody.truncated).toBe(true);
  });
});

describe("workspace Home overview", () => {
  it("counts actionable items in the actor time zone, scopes unread notes per reader and supports mine", async () => {
    const user = await makeUser("home", { timezone: "Asia/Kolkata" });
    const other = await makeUser("home-other", { timezone: "Asia/Kolkata" });
    const now = new Date("2026-12-28T06:00:00.000Z"); // 11:30 IST on 28 Dec

    const today1 = await makeClient(user.id, "Today One", {
      nextActionAt: new Date("2026-12-28T05:00:00.000Z"),
      nextAction: "Call back",
    });
    const boundary = await makeClient(user.id, "Boundary Client", {
      stage: "CONTACTED",
      nextActionAt: new Date("2026-12-27T20:00:00.000Z"),
      nextAction: "Send recap",
    });
    await makeClient(other.id, "Other Overdue", {
      stage: "INTERESTED",
      nextActionAt: new Date("2026-12-27T18:00:00.000Z"),
    });
    await makeClient(user.id, "Future Client", {
      nextActionAt: new Date("2026-12-29T10:00:00.000Z"),
    });
    await makeClient(user.id, "Won Client", {
      stage: "WON",
      nextActionAt: new Date("2026-12-28T05:00:00.000Z"),
    });
    await makeClient(other.id, "Lost Client", {
      stage: "LOST",
      nextActionAt: new Date("2026-12-27T10:00:00.000Z"),
    });
    const deleted = await makeClient(user.id, "Deleted Client", {
      nextActionAt: new Date("2026-12-28T05:00:00.000Z"),
      deletedAt: new Date("2026-12-27T12:00:00.000Z"),
    });
    const teamInput = await makeClient(user.id, "Team Input Mine");
    const teamInputOther = await makeClient(other.id, "Team Input Other");

    const contact = await makeContact(today1.id, "Home Contact");
    const deletedContact = await makeContact(deleted.id, "Deleted Contact");
    const noteUnread = await makeCallLog(today1.id, contact.id, other.id);
    const noteRead = await makeCallLog(today1.id, contact.id, user.id);
    const teamInputNote = await makeCallLog(teamInput.id, contact.id, user.id, {
      needsTeamInput: true,
    });
    const teamInputOtherNote = await makeCallLog(teamInputOther.id, contact.id, other.id, {
      needsTeamInput: true,
    });
    await makeCallLog(today1.id, contact.id, other.id, {
      deletedAt: new Date("2026-12-27T11:00:00.000Z"),
    });
    await makeCallLog(deleted.id, deletedContact.id, other.id);
    await prisma.noteRead.create({ data: { callLogId: noteRead.id, userId: user.id } });
    await prisma.noteRead.create({
      data: { callLogId: teamInputOtherNote.id, userId: user.id },
    });
    void noteUnread;
    void teamInputNote;

    await prisma.activityLog.create({
      data: {
        actorId: user.id,
        entityType: "Client",
        entityId: today1.id,
        action: "client.created",
        metadata: { clientCode: today1.clientCode },
      },
    });
    await prisma.activityLog.create({
      data: {
        actorId: user.id,
        entityType: "WorkspaceSetting",
        entityId: WORKSPACE_PLAYBOOK_KEY,
        action: "workspace.settings_updated",
        metadata: { version: 1 },
      },
    });

    const shared = await getHomeOverview(prisma, { userId: user.id }, { now, scope: "shared" });
    expect(shared.timeZone).toBe("Asia/Kolkata");
    expect(shared.contactOverview).toMatchObject({ total: 8, attended: 3, uncontacted: 5, upcoming: 1, completed: 0 });
    expect(shared.counts).toEqual({
      followUpsToday: 2,
      overdue: 1,
      openLeads: 6,
      unreadCallNotes: 2,
      needsTeamInput: 2,
    });
    expect(shared.todayItems.map((item) => item.id)).toEqual([boundary.id, today1.id]);
    expect(shared.overdueItems).toHaveLength(1);
    expect(shared.links).toEqual({
      today: "/clients?view=today",
      overdue: "/clients?view=overdue",
      openLeads: "/clients?view=open",
      unreadCallNotes: "/calls?unseen=true",
      needsTeamInput: "/clients?view=team-input",
    });
    const stageCounts = Object.fromEntries(
      shared.stageSnapshot.map((entry) => [entry.stage, entry.count]),
    );
    expect(stageCounts.NEW).toBe(4);
    expect(stageCounts.CONTACTED).toBe(1);
    expect(stageCounts.INTERESTED).toBe(1);
    expect(stageCounts.WON).toBe(1);
    expect(stageCounts.LOST).toBe(1);
    expect(shared.recentActivity.some((item) => item.action === "client.created")).toBe(true);
    expect(shared.recentActivity.some((item) => item.entityType === "WorkspaceSetting")).toBe(false);
    const createdActivity = shared.recentActivity.find((item) => item.action === "client.created");
    expect(createdActivity?.href).toBe(`/clients/${today1.id}`);

    const mine = await getHomeOverview(prisma, { userId: user.id }, { now, scope: "mine" });
    expect(mine.scope).toBe("mine");
    expect(mine.counts).toEqual({
      followUpsToday: 2,
      overdue: 0,
      openLeads: 4,
      unreadCallNotes: 2,
      needsTeamInput: 1,
    });
    expect(mine.links.today).toBe(`/clients?view=today&ownerId=${user.id}`);
    expect(mine.links.needsTeamInput).toBe(`/clients?view=team-input&ownerId=${user.id}`);
    expect(mine.stageSnapshot.find((entry) => entry.stage === "NEW")?.href).toBe(
      `/clients?stage=NEW&ownerId=${user.id}`,
    );

    const otherShared = await getHomeOverview(prisma, { userId: other.id }, { now });
    expect(otherShared.counts.unreadCallNotes).toBe(4);

    // Switching the actor time zone changes the calendar-day boundary.
    await updateUserTimezone(
      prisma,
      { userId: user.id },
      { timezone: "UTC", expectedVersion: user.version },
    );
    const utcOverview = await getHomeOverview(prisma, { userId: user.id }, { now, scope: "shared" });
    expect(utcOverview.timeZone).toBe("UTC");
    expect(utcOverview.counts.followUpsToday).toBe(1);
    expect(utcOverview.counts.overdue).toBe(2);
    const utcMine = await getHomeOverview(prisma, { userId: user.id }, { now, scope: "mine" });
    expect(utcMine.counts.overdue).toBe(1);
  });
});

describe("workspace settings API and audit", () => {
  it("rejects unauthenticated and unsafe requests", async () => {
    const user = await makeUser("settings-guard");
    const cookie = await cookieFor(user.id);
    const body = { expectedVersion: 0, introCallScript: "Hi", discoveryChecklist: ["One"] };

    expect((await settingsGet(apiRequest("/api/settings"))).status).toBe(401);
    expect(
      (await settingsPatch(apiRequest("/api/settings", { method: "PATCH", body }))).status,
    ).toBe(401);
    expect(
      (
        await settingsPatch(
          apiRequest("/api/settings", {
            method: "PATCH",
            cookie,
            body,
            origin: "https://evil.example.test",
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await settingsPatch(
          apiRequest("/api/settings", {
            method: "PATCH",
            cookie,
            body,
            contentType: "text/plain",
          }),
        )
      ).status,
    ).toBe(415);
    expect(
      (
        await settingsPatch(
          apiRequest("/api/settings", {
            method: "PATCH",
            cookie,
            rawBody: "{",
          }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await settingsPatch(
          apiRequest("/api/settings", {
            method: "PATCH",
            cookie,
            body: { expectedVersion: 0, introCallScript: "Hi", discoveryChecklist: [] },
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await settingsPatch(
          apiRequest("/api/settings", {
            method: "PATCH",
            cookie,
            body: {
              expectedVersion: 1,
              introCallScript: "Hi",
              discoveryChecklist: Array.from({ length: 31 }, (_, i) => `Item ${i}`),
            },
          }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await timezonePatch(
          apiRequest("/api/settings/timezone", {
            method: "PATCH",
            body: { timezone: "UTC", expectedVersion: 0 },
          }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await timezonePatch(
          apiRequest("/api/settings/timezone", {
            method: "PATCH",
            cookie,
            body: { timezone: "UTC", expectedVersion: 1 },
            origin: "https://evil.example.test",
          }),
        )
      ).status,
    ).toBe(403);
  });

  it("exposes safe member projections and saves workspace playbook with version checks and audit", async () => {
    const actor = await makeUser("settings-a", {
      passwordHash: "synthetic-placeholder-hash-not-a-credential",
    });
    const otherAdmin = await makeUser("settings-b");
    const cookie = await cookieFor(actor.id);
    const otherCookie = await cookieFor(otherAdmin.id);

    const getResponse = await settingsGet(apiRequest("/api/settings", { cookie }));
    expect(getResponse.status).toBe(200);
    expect(getResponse.headers.get("cache-control")).toBe("no-store, max-age=0");
    const rawText = await getResponse.clone().text();
    expect(rawText).not.toContain("passwordHash");
    expect(rawText).not.toContain("synthetic-placeholder-hash-not-a-credential");
    expect(rawText).not.toContain("tokenHash");
    const settings = (await getResponse.json()) as {
      user: { id: string; email: string; timezone: string; version: number };
      workspace: {
        introCallScript: string;
        discoveryChecklist: string[];
        version: number;
        updatedAt: string | null;
      };
      members: Array<Record<string, unknown>>;
    };
    expect(settings.user.id).toBe(actor.id);
    expect(settings.workspace.version).toBe(0);
    expect(settings.workspace.introCallScript.length).toBeGreaterThan(0);
    expect(settings.workspace.discoveryChecklist.length).toBeGreaterThan(0);
    const actorMember = settings.members.find((member) => member.id === actor.id);
    expect(actorMember).toBeDefined();
    expect(Object.keys(actorMember!).sort()).toEqual([
      "email",
      "id",
      "name",
      "role",
      "state",
      "timezone",
    ]);

    const createResponse = await settingsPatch(
      apiRequest("/api/settings", {
        method: "PATCH",
        cookie,
        body: {
          expectedVersion: 0,
          introCallScript: "Hello from the studio",
          discoveryChecklist: ["Ask about budget", "Confirm timeline"],
        },
      }),
    );
    expect(createResponse.status).toBe(200);
    const created = (await createResponse.json()) as {
      workspace: {
        introCallScript: string;
        discoveryChecklist: string[];
        version: number;
        updatedBy: { id: string } | null;
      };
    };
    expect(created.workspace).toMatchObject({
      introCallScript: "Hello from the studio",
      discoveryChecklist: ["Ask about budget", "Confirm timeline"],
      version: 1,
    });
    expect(created.workspace.updatedBy?.id).toBe(actor.id);

    const stored = await prisma.workspaceSetting.findUnique({
      where: { key: WORKSPACE_PLAYBOOK_KEY },
      select: { value: true, version: true, updatedById: true },
    });
    expect(stored?.version).toBe(1);
    expect(stored?.updatedById).toBe(actor.id);
    expect(stored?.value).toEqual({
      introCallScript: "Hello from the studio",
      discoveryChecklist: ["Ask about budget", "Confirm timeline"],
    });

    const firstAudit = await prisma.activityLog.findMany({
      where: { entityType: "WorkspaceSetting", entityId: WORKSPACE_PLAYBOOK_KEY },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(firstAudit).toHaveLength(1);
    expect(firstAudit[0].actorId).toBe(actor.id);
    expect(firstAudit[0].action).toBe("workspace.settings_updated");
    expect(firstAudit[0].metadata).toMatchObject({
      version: 1,
      previousVersion: 0,
      changedFields: ["introCallScript", "discoveryChecklist"],
    });

    // Any active admin can edit the shared workspace setting.
    const updateResponse = await settingsPatch(
      apiRequest("/api/settings", {
        method: "PATCH",
        cookie: otherCookie,
        body: {
          expectedVersion: 1,
          introCallScript: "Hello from the studio",
          discoveryChecklist: ["Ask about budget", "Confirm timeline", "Agree next step"],
        },
      }),
    );
    expect(updateResponse.status).toBe(200);
    const updated = (await updateResponse.json()) as {
      workspace: { version: number; updatedBy: { id: string } | null };
    };
    expect(updated.workspace.version).toBe(2);
    expect(updated.workspace.updatedBy?.id).toBe(otherAdmin.id);

    const secondAudit = await prisma.activityLog.findMany({
      where: { entityType: "WorkspaceSetting", entityId: WORKSPACE_PLAYBOOK_KEY },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(secondAudit).toHaveLength(2);
    expect(secondAudit[1].actorId).toBe(otherAdmin.id);
    expect(secondAudit[1].metadata).toMatchObject({
      version: 2,
      previousVersion: 1,
      changedFields: ["discoveryChecklist"],
    });

    const staleResponse = await settingsPatch(
      apiRequest("/api/settings", {
        method: "PATCH",
        cookie,
        body: {
          expectedVersion: 1,
          introCallScript: "Stale edit",
          discoveryChecklist: [],
        },
      }),
    );
    expect(staleResponse.status).toBe(409);
    expect(await staleResponse.json()).toMatchObject({
      code: "STALE_VERSION",
      currentVersion: 2,
    });
    const afterStale = await prisma.workspaceSetting.findUnique({
      where: { key: WORKSPACE_PLAYBOOK_KEY },
      select: { value: true, version: true },
    });
    expect(afterStale?.version).toBe(2);
    expect(afterStale?.value).toEqual({
      introCallScript: "Hello from the studio",
      discoveryChecklist: ["Ask about budget", "Confirm timeline", "Agree next step"],
    });
    expect(
      await prisma.activityLog.count({
        where: { entityType: "WorkspaceSetting", entityId: WORKSPACE_PLAYBOOK_KEY },
      }),
    ).toBe(2);

    const refreshed = await settingsGet(apiRequest("/api/settings", { cookie }));
    const refreshedBody = (await refreshed.json()) as {
      workspace: { version: number; introCallScript: string; discoveryChecklist: string[] };
    };
    expect(refreshedBody.workspace).toMatchObject({
      version: 2,
      introCallScript: "Hello from the studio",
      discoveryChecklist: ["Ask about budget", "Confirm timeline", "Agree next step"],
    });
  });

  it("updates user timezone with validation, optimistic versions and audit", async () => {
    const user = await makeUser("timezone", { timezone: "Asia/Kolkata" });
    const cookie = await cookieFor(user.id);

    const invalid = await timezonePatch(
      apiRequest("/api/settings/timezone", {
        method: "PATCH",
        cookie,
        body: { timezone: "Mars/Phobos", expectedVersion: 0 },
      }),
    );
    expect(invalid.status).toBe(400);
    const afterInvalid = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { timezone: true, version: true },
    });
    expect(afterInvalid).toEqual({ timezone: "Asia/Kolkata", version: 0 });

    const valid = await timezonePatch(
      apiRequest("/api/settings/timezone", {
        method: "PATCH",
        cookie,
        body: { timezone: "America/New_York", expectedVersion: 0 },
      }),
    );
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({
      timezone: "America/New_York",
      version: 1,
      changed: true,
    });
    const afterValid = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { timezone: true, version: true },
    });
    expect(afterValid).toEqual({ timezone: "America/New_York", version: 1 });
    const timezoneAudit = await prisma.activityLog.findMany({
      where: { entityType: "User", entityId: user.id, action: "user.timezone_changed" },
    });
    expect(timezoneAudit).toHaveLength(1);
    expect(timezoneAudit[0].actorId).toBe(user.id);
    expect(timezoneAudit[0].metadata).toEqual({
      from: "Asia/Kolkata",
      to: "America/New_York",
    });

    const stale = await timezonePatch(
      apiRequest("/api/settings/timezone", {
        method: "PATCH",
        cookie,
        body: { timezone: "Europe/London", expectedVersion: 0 },
      }),
    );
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "STALE_VERSION", currentVersion: 1 });

    const unchanged = await timezonePatch(
      apiRequest("/api/settings/timezone", {
        method: "PATCH",
        cookie,
        body: { timezone: "America/New_York", expectedVersion: 1 },
      }),
    );
    expect(unchanged.status).toBe(200);
    expect(await unchanged.json()).toEqual({
      timezone: "America/New_York",
      version: 1,
      changed: false,
    });
    expect(
      await prisma.activityLog.count({
        where: { entityType: "User", entityId: user.id, action: "user.timezone_changed" },
      }),
    ).toBe(1);
  });
});
