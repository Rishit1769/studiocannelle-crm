import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import {
  DEFAULT_OWNER_EMAIL,
  createClientSchema,
  listClientsQuerySchema,
} from "@/lib/validation/clients";
import {
  createClient,
  getClientDetail,
  listClients,
  updateClient,
} from "@/server/services/clients";
import { softDeleteWork, restoreWork } from "@/server/services/work/trash";
import { getCalendar } from "@/server/services/work/events";
import { createNote, listNotes, updateNote } from "@/server/services/work/notes";
import { issueSession } from "@/server/auth/session";
import { sessionCookieName, shouldUseSecureCookie } from "@/server/auth/config";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import { GET as membersRoute } from "@/app/api/clients/members/route";
import { GET as servicesRoute } from "@/app/api/clients/services/route";
import {
  GET as savedViewsRoute,
  POST as savedViewCreateRoute,
} from "@/app/api/clients/saved-views/route";
import {
  DELETE as savedViewDeleteRoute,
  PATCH as savedViewUpdateRoute,
} from "@/app/api/clients/saved-views/[id]/route";
import { POST as importPreviewRoute } from "@/app/api/clients/import/preview/route";
import { POST as importCommitRoute } from "@/app/api/clients/import/commit/route";
import { GET as importTemplateRoute } from "@/app/api/clients/import/template/route";
import { GET as exportRoute } from "@/app/api/clients/export/route";
import { CSV_IMPORT_FIELDS, parseCsv } from "@/lib/csv";
import { deleteDeliveryRows } from "./helpers/delivery-cleanup";

vi.mock("@/server/db", () => ({
  getPrismaClient: async () =>
    (globalThis as { __clientsCompletionPrisma?: unknown }).__clientsCompletionPrisma,
  resolveRuntimeDatabaseUrl: async () => "",
  createPrismaClient: () => {
    throw new Error("Runtime Prisma client is not used in integration tests.");
  },
}));

const TEST_SECRET = "test-only-clients-completion-secret-0123456789abcdef0123456789";
const FIXED_NOW = new Date("2026-12-27T10:00:00.000Z");
const FUTURE_ISO = "2027-01-05T10:00:00.000Z";
const IMPORT_FUTURE_ISO = "2030-01-01T10:00:00.000Z";

let databaseUrl: string;
let prisma: NodePrismaClient;
const createdUserIds = new Set<string>();
const createdClientIds = new Set<string>();

async function makeUser(
  label: string,
  overrides: { email?: string; state?: "ACTIVE" | "PENDING" | "INACTIVE"; name?: string } = {},
) {
  const user = await prisma.user.create({
    data: {
      email: overrides.email ?? `it-clients-completion-${label}-${randomUUID()}@example.test`,
      name: overrides.name ?? `Synthetic ${label}`,
      role: "ADMIN",
      state: overrides.state ?? "ACTIVE",
      timezone: "Asia/Kolkata",
    },
  });
  createdUserIds.add(user.id);
  return user;
}

async function makeClient(
  actorId: string,
  brandName: string,
  overrides: Record<string, unknown> = {},
) {
  const input = createClientSchema.parse({
    brandName,
    ownerId: actorId,
    nextAction: "Follow up",
    nextActionAt: FUTURE_ISO,
    ...overrides,
  });
  const result = await createClient(prisma, { userId: actorId }, input, { now: FIXED_NOW });
  createdClientIds.add(result.client.id);
  return result;
}

async function cleanupAll() {
  const clientIds = [...createdClientIds];
  const userIds = [...createdUserIds];
  let contactIds: string[] = [];
  if (clientIds.length > 0) {
    const contacts = await prisma.contact.findMany({
      where: { clientId: { in: clientIds } },
      select: { id: true },
    });
    contactIds = contacts.map((contact) => contact.id);
  }
  const activityOr: Array<Record<string, unknown>> = [];
  if (clientIds.length > 0 || contactIds.length > 0) {
    activityOr.push({ entityId: { in: [...clientIds, ...contactIds] } });
  }
  if (userIds.length > 0) {
    // ImportBatch ids are not tracked separately; delete by actor before users.
    await prisma.activityLog.deleteMany({
      where: {
        OR: [
          { actorId: { in: userIds } },
          ...(clientIds.length > 0 || contactIds.length > 0
            ? [{ entityId: { in: [...clientIds, ...contactIds] } }]
            : []),
        ],
      },
    });
    await prisma.savedView.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.importBatch.deleteMany({ where: { actorId: { in: userIds } } });
  }
  void activityOr;
  if (clientIds.length > 0) {
    await prisma.comment.deleteMany({
      where: { callLog: { clientId: { in: clientIds } } },
    });
    await prisma.callLog.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.stageHistory.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.clientService.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.contact.deleteMany({ where: { clientId: { in: clientIds } } });
    await deleteDeliveryRows(prisma, clientIds);
    await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
  }
  if (userIds.length > 0) {
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  createdClientIds.clear();
  createdUserIds.clear();
}

beforeAll(() => {
  process.env.AUTH_SECRET = TEST_SECRET;
  databaseUrl = getTestDatabaseUrl();
  runTestMigrations(databaseUrl);
  prisma = createNodePrismaClient(databaseUrl);
  (globalThis as { __clientsCompletionPrisma?: unknown }).__clientsCompletionPrisma = prisma;
});

afterEach(async () => {
  await cleanupAll();
});

afterAll(async () => {
  await cleanupAll();
  if (prisma) await prisma.$disconnect();
});

function apiContext(params: { id: string }) {
  return { params: Promise.resolve(params) };
}

async function cookieFor(userId: string) {
  const name = sessionCookieName(shouldUseSecureCookie());
  const session = await issueSession(prisma, { userId, secret: TEST_SECRET, salt: name });
  return `${name}=${session.token}`;
}

function jsonRequest(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    origin?: string;
    contentType?: string;
  } = {},
) {
  const headers: Record<string, string> = {
    origin: options.origin ?? "http://localhost:3000",
    "content-type": options.contentType ?? "application/json",
  };
  if (options.cookie) headers.cookie = options.cookie;
  return new Request(`http://localhost:3000${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

describe("client API completion: services, members and activity", () => {
  it("returns services on list rows and exposes safe member/service choices", async () => {
    const actor = await makeUser("choices");
    const inactive = await makeUser("inactive-choice", { state: "INACTIVE" });
    let navleen = await prisma.user.findUnique({ where: { email: DEFAULT_OWNER_EMAIL } });
    if (!navleen) {
      navleen = await prisma.user.create({
        data: {
          email: DEFAULT_OWNER_EMAIL,
          name: "Navleen",
          role: "ADMIN",
          state: "ACTIVE",
          timezone: "Asia/Kolkata",
        },
      });
      createdUserIds.add(navleen.id);
    }
    const cookie = await cookieFor(actor.id);
    const tag = randomUUID();
    const created = await makeClient(actor.id, `Choices ${tag}`, {
      services: [
        { key: "brand_identity" },
        { key: "other", otherDetail: "Naming" },
      ],
    });

    const list = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({ search: tag, pageSize: "10" }),
      { now: FIXED_NOW },
    );
    const item = list.items.find((row) => row.id === created.client.id);
    expect(item?.services).toEqual([
      expect.objectContaining({ key: "brand_identity", name: "Brand Identity" }),
      expect.objectContaining({ key: "other", name: "Other", otherDetail: "Naming" }),
    ]);

    const unauth = await membersRoute(jsonRequest("/api/clients/members"));
    expect(unauth.status).toBe(401);
    const members = await membersRoute(
      jsonRequest("/api/clients/members", { cookie }),
    );
    expect(members.status).toBe(200);
    expect(members.headers.get("cache-control")).toContain("no-store");
    const membersBody = await members.json();
    const memberIds = membersBody.members.map((member: { id: string }) => member.id);
    expect(memberIds).toContain(actor.id);
    expect(memberIds).not.toContain(inactive.id);
    for (const member of membersBody.members) {
      expect(Object.keys(member).sort()).toEqual(["email", "id", "name"]);
    }
    expect(membersBody.defaultOwnerId).toBe(navleen!.id);
    expect(JSON.stringify(membersBody)).not.toContain("passwordHash");

    const services = await servicesRoute(
      jsonRequest("/api/clients/services", { cookie }),
    );
    expect(services.status).toBe(200);
    const servicesBody = await services.json();
    expect(
      servicesBody.services.map((service: { key: string }) => service.key),
    ).toEqual(["brand_identity", "digital_experiences", "creative_direction", "other"]);
  });

  it("includes call-note, comment and deletion activity with sanitized metadata", async () => {
    const actor = await makeUser("activity");
    const tag = randomUUID();
    const created = await makeClient(actor.id, `Activity ${tag}`, {
      contacts: [{ name: "Activity Contact", isPrimary: true }],
    });
    const contact = created.client.contacts[0]!;
    const callLog = await prisma.callLog.create({
      data: {
        clientId: created.client.id,
        contactId: contact.id,
        authorId: actor.id,
        calledAt: FIXED_NOW,
        outcome: "INTERESTED",
      },
    });
    const comment = await prisma.comment.create({
      data: {
        authorId: actor.id,
        callLogId: callLog.id,
        body: "SECRET COMMENT BODY",
      },
    });
    const commentId = comment.id;
    await prisma.activityLog.createMany({
      data: [
        {
          actorId: actor.id,
          entityType: "CallLog",
          entityId: callLog.id,
          action: "call_log.created",
          metadata: { clientId: created.client.id, outcome: "INTERESTED", discussion: "SECRET DISCUSSION" },
        },
        {
          actorId: actor.id,
          entityType: "Comment",
          entityId: commentId,
          action: "comment.created",
          metadata: { callLogId: callLog.id, body: "SECRET BODY", mentionCount: 1 },
        },
        {
          actorId: actor.id,
          entityType: "CallLog",
          entityId: callLog.id,
          action: "call_log.deleted",
          metadata: { clientId: created.client.id, body: "SECRET DELETED BODY" },
        },
      ],
    });

    const detail = await getClientDetail(prisma, created.client.id);
    const actions = detail.client.activity.map((entry) => entry.action);
    expect(actions).toContain("call_log.created");
    expect(actions).toContain("comment.created");
    expect(actions).toContain("call_log.deleted");
    const serialized = JSON.stringify(detail.client.activity);
    expect(serialized).not.toContain("SECRET DISCUSSION");
    expect(serialized).not.toContain("SECRET BODY");
    expect(serialized).not.toContain("SECRET DELETED BODY");
    const commentActivity = detail.client.activity.find(
      (entry) => entry.action === "comment.created",
    );
    expect(commentActivity?.metadata).toEqual({ callLogId: callLog.id, mentionCount: 1 });
  });
});

describe("saved views API", () => {
  const viewBody = {
    name: "Today hot leads",
    filters: { view: "today", priority: "HOT" },
    columns: [
      { key: "brandName", visible: true },
      { key: "stage", visible: false },
    ],
    sort: { by: "nextActionAt", order: "asc" },
  };

  it("scopes views to the current user, enforces unique names and validates same-origin writes", async () => {
    const actorA = await makeUser("views-a");
    const actorB = await makeUser("views-b");
    const cookieA = await cookieFor(actorA.id);
    const cookieB = await cookieFor(actorB.id);

    const unauth = await savedViewsRoute(jsonRequest("/api/clients/saved-views"));
    expect(unauth.status).toBe(401);

    const crossOrigin = await savedViewCreateRoute(
      jsonRequest("/api/clients/saved-views", {
        method: "POST",
        cookie: cookieA,
        origin: "http://evil.example",
        body: viewBody,
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const invalid = await savedViewCreateRoute(
      jsonRequest("/api/clients/saved-views", {
        method: "POST",
        cookie: cookieA,
        body: { ...viewBody, columns: [{ key: "passwordHash", visible: true }] },
      }),
    );
    expect(invalid.status).toBe(400);

    const createdA = await savedViewCreateRoute(
      jsonRequest("/api/clients/saved-views", {
        method: "POST",
        cookie: cookieA,
        body: viewBody,
      }),
    );
    expect(createdA.status).toBe(201);
    const viewA = (await createdA.json()).view;
    expect(viewA).toMatchObject({
      name: "Today hot leads",
      filters: { view: "today", priority: "HOT" },
      columns: viewBody.columns,
      sort: { by: "nextActionAt", order: "asc" },
    });

    const duplicate = await savedViewCreateRoute(
      jsonRequest("/api/clients/saved-views", {
        method: "POST",
        cookie: cookieA,
        body: { ...viewBody, sort: { by: "brandName", order: "desc" } },
      }),
    );
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).code).toBe("SAVED_VIEW_NAME_TAKEN");

    const createdB = await savedViewCreateRoute(
      jsonRequest("/api/clients/saved-views", {
        method: "POST",
        cookie: cookieB,
        body: viewBody,
      }),
    );
    expect(createdB.status).toBe(201);
    const viewB = (await createdB.json()).view;

    const listA = await savedViewsRoute(
      jsonRequest("/api/clients/saved-views", { cookie: cookieA }),
    );
    const listABody = await listA.json();
    expect(listABody.views.map((view: { id: string }) => view.id)).toEqual([viewA.id]);

    const foreignPatch = await savedViewUpdateRoute(
      jsonRequest(`/api/clients/saved-views/${viewB.id}`, {
        method: "PATCH",
        cookie: cookieA,
        body: { expectedUpdatedAt: viewB.updatedAt, name: "Hijack" },
      }),
      apiContext({ id: viewB.id }),
    );
    expect(foreignPatch.status).toBe(404);

    const foreignDelete = await savedViewDeleteRoute(
      jsonRequest(`/api/clients/saved-views/${viewB.id}`, {
        method: "DELETE",
        cookie: cookieA,
        body: { expectedUpdatedAt: viewB.updatedAt },
      }),
      apiContext({ id: viewB.id }),
    );
    expect(foreignDelete.status).toBe(404);

    const missingToken = await savedViewUpdateRoute(
      jsonRequest(`/api/clients/saved-views/${viewA.id}`, {
        method: "PATCH",
        cookie: cookieA,
        body: { name: "Missing token" },
      }),
      apiContext({ id: viewA.id }),
    );
    expect(missingToken.status).toBe(400);

    const invalidToken = await savedViewUpdateRoute(
      jsonRequest(`/api/clients/saved-views/${viewA.id}`, {
        method: "PATCH",
        cookie: cookieA,
        body: { expectedUpdatedAt: "not-a-date", name: "Invalid token" },
      }),
      apiContext({ id: viewA.id }),
    );
    expect(invalidToken.status).toBe(400);

    const updated = await savedViewUpdateRoute(
      jsonRequest(`/api/clients/saved-views/${viewA.id}`, {
        method: "PATCH",
        cookie: cookieA,
        body: {
          expectedUpdatedAt: viewA.updatedAt,
          columns: [
            { key: "brandName", visible: true },
            { key: "owner", visible: true },
            { key: "stage", visible: false },
          ],
          sort: { by: "brandName", order: "desc" },
        },
      }),
      apiContext({ id: viewA.id }),
    );
    expect(updated.status).toBe(200);
    const updatedBody = await updated.json();
    expect(updatedBody.view.columns).toHaveLength(3);
    expect(updatedBody.view.sort).toEqual({ by: "brandName", order: "desc" });
    expect(updatedBody.view.updatedAt).not.toBe(viewA.updatedAt);

    const staleUpdate = await savedViewUpdateRoute(
      jsonRequest(`/api/clients/saved-views/${viewA.id}`, {
        method: "PATCH",
        cookie: cookieA,
        body: { expectedUpdatedAt: viewA.updatedAt, name: "Stale write" },
      }),
      apiContext({ id: viewA.id }),
    );
    expect(staleUpdate.status).toBe(409);
    expect((await staleUpdate.json()).code).toBe("STALE_VERSION");

    const afterStale = await savedViewsRoute(
      jsonRequest("/api/clients/saved-views", { cookie: cookieA }),
    );
    const afterStaleView = (await afterStale.json()).views.find(
      (view: { id: string }) => view.id === viewA.id,
    );
    expect(afterStaleView.name).toBe("Today hot leads");

    const missingDeleteToken = await savedViewDeleteRoute(
      jsonRequest(`/api/clients/saved-views/${viewA.id}`, {
        method: "DELETE",
        cookie: cookieA,
        body: {},
      }),
      apiContext({ id: viewA.id }),
    );
    expect(missingDeleteToken.status).toBe(400);

    const staleDelete = await savedViewDeleteRoute(
      jsonRequest(`/api/clients/saved-views/${viewA.id}`, {
        method: "DELETE",
        cookie: cookieA,
        body: { expectedUpdatedAt: viewA.updatedAt },
      }),
      apiContext({ id: viewA.id }),
    );
    expect(staleDelete.status).toBe(409);
    expect((await staleDelete.json()).code).toBe("STALE_VERSION");

    const deleted = await savedViewDeleteRoute(
      jsonRequest(`/api/clients/saved-views/${viewA.id}`, {
        method: "DELETE",
        cookie: cookieA,
        body: { expectedUpdatedAt: updatedBody.view.updatedAt },
      }),
      apiContext({ id: viewA.id }),
    );
    expect(deleted.status).toBe(200);
    expect((await deleted.json()).ok).toBe(true);
    const afterDelete = await savedViewsRoute(
      jsonRequest("/api/clients/saved-views", { cookie: cookieA }),
    );
    expect((await afterDelete.json()).views).toEqual([]);
  });

  it("accepts only one concurrent PATCH for the same updatedAt token", async () => {
    const actor = await makeUser("views-race");
    const cookie = await cookieFor(actor.id);
    const created = await savedViewCreateRoute(
      jsonRequest("/api/clients/saved-views", {
        method: "POST",
        cookie,
        body: viewBody,
      }),
    );
    expect(created.status).toBe(201);
    const view = (await created.json()).view;

    const first = savedViewUpdateRoute(
      jsonRequest(`/api/clients/saved-views/${view.id}`, {
        method: "PATCH",
        cookie,
        body: {
          expectedUpdatedAt: view.updatedAt,
          sort: { by: "brandName", order: "asc" },
        },
      }),
      apiContext({ id: view.id }),
    );
    const second = savedViewUpdateRoute(
      jsonRequest(`/api/clients/saved-views/${view.id}`, {
        method: "PATCH",
        cookie,
        body: {
          expectedUpdatedAt: view.updatedAt,
          sort: { by: "nextActionAt", order: "desc" },
        },
      }),
      apiContext({ id: view.id }),
    );
    const responses = await Promise.all([first, second]);
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([200, 409]);
    const rejected = responses.find((response) => response.status === 409);
    expect(rejected).toBeDefined();
    expect((await rejected!.json()).code).toBe("STALE_VERSION");
  });
});

describe("CSV import preview and commit", () => {
  it("reports session-store unavailability as a recoverable server error and denies the import", async () => {
    const actor = await makeUser("import-session-outage");
    const cookie = await cookieFor(actor.id);
    const csv = `Business name,Owner,Next Action,Next Action At\nSynthetic outage row,${actor.email},Call,2030-01-01T10:00:00Z`;
    const holder = globalThis as { __clientsCompletionPrisma?: unknown };
    holder.__clientsCompletionPrisma = { session: { findUnique: async () => { throw new Error("Synthetic unavailable session store"); } } };
    try {
      const failed = await importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv } }));
      expect(failed.status).toBe(500);
      expect(await failed.json()).toMatchObject({ code: "INTERNAL_ERROR" });
    } finally {
      holder.__clientsCompletionPrisma = prisma;
    }
    expect(await prisma.importBatch.count({ where: { actorId: actor.id } })).toBe(0);
    const recovered = await importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv } }));
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).validRowCount).toBe(1);
  });

  function buildCsv(tag: string, actorEmail: string, existingBrand: string) {
    const header = [
      "Brand Name",
      "Website",
      "Stage",
      "Priority",
      "Next Action",
      "Next Action At",
      "Owner Email",
      "Services",
      "Service Other Detail",
      "Contact Name",
      "Contact Email",
      "Contact Phone",
      "Do Not Contact",
      "Do Not Contact Reason",
      "Do Not Contact Confirmed",
    ].join(",");
    const rows = [
      `"Import Alpha, ${tag}",https://alpha.example,NEW,WARM,Call,${IMPORT_FUTURE_ISO},${actorEmail},brand_identity|other,Naming workshop,Asha Rao,asha@example.test,+91 98765 43210,false,,`,
      `Import Bad ${tag},javascript:alert(1),NEW,WARM,Call,${IMPORT_FUTURE_ISO},${actorEmail},brand_identity,,Bad Contact,bad@example.test,,false,,`,
      `"${existingBrand}",https://dup.example,NEW,WARM,Call,${IMPORT_FUTURE_ISO},${actorEmail},digital_experiences,,Dup Contact,dup@example.test,,false,,`,
      `Import DNC ${tag},https://dnc.example,NEW,WARM,Call,${IMPORT_FUTURE_ISO},${actorEmail},brand_identity,,Dnc Contact,dnc@example.test,,true,Asked not to call,false`,
    ];
    return `${header}\r\n${rows.join("\r\n")}\r\n`;
  }

  it("imports the screenshot-shaped synthetic fixture, preserves unmapped details and rejects repeat lead IDs", async () => {
    const actor = await makeUser("synthetic-import");
    const tag = randomUUID();
    const fixture = readFileSync(new URL("../fixtures/synthetic-leads.csv", import.meta.url), "utf8");
    const csv = fixture.replace("My notes\n", "My notes,Owner Email\n").replace("SYN-001", tag).trimEnd() + `,${actor.email}\n`;
    const cookie = await cookieFor(actor.id);
    const preview = await importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv } }));
    expect(preview.status).toBe(200);
    const batch = await preview.json();
    expect(batch.validRowCount).toBe(1);
    const commit = await importCommitRoute(jsonRequest("/api/clients/import/commit", { method: "POST", cookie, body: { csv, batchId: batch.batchId, confirm: true, skipDuplicates: true } }));
    expect(commit.status).toBe(200);
    const result = await commit.json();
    expect(result.processedRows).toBe(1);
    const id = result.importedClientIds[0];
    createdClientIds.add(id);
    const detail = await getClientDetail(prisma, id);
    expect(detail.client.externalLeadId).toBe(tag);
    expect(detail.client.importedDetails).toMatchObject({ "My notes": "First line\nSecond line", "Area group": "North" });
    const repeat = await importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv } }));
    expect((await repeat.json()).rows[0].errors).toContainEqual(expect.objectContaining({ code: "DUPLICATE_EXTERNAL_ID" }));
    const malformed = await importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv: "Business name,Phone\nExtra,123,extra" } }));
    expect((await malformed.json()).rows[0].errors).toContainEqual(expect.objectContaining({ code: "CSV_COLUMN_COUNT" }));
    const invalidCsv = `Business name,Phone,Owner,Next Action,Next Action At\nInvalid date,123456abc,${actor.email},Call,31/02/2030`;
    const invalid = await importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv: invalidCsv } }));
    expect((await invalid.json()).rows[0].errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: "contactPhone" }), expect.objectContaining({ field: "nextActionAt" })]));

    const raceCsv = `Business name,Lead ID,Owner,Next Action,Next Action At\nConcurrent ${tag},${tag}-race,${actor.email},Call,2030-01-01T10:00:00.000Z`;
    const racePreviews = await Promise.all([1, 2].map(() => importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv: raceCsv } }))));
    const raceBatches = await Promise.all(racePreviews.map((response) => response.json()));
    const raceCommits = await Promise.all(raceBatches.map((batch) => importCommitRoute(jsonRequest("/api/clients/import/commit", { method: "POST", cookie, body: { csv: raceCsv, batchId: batch.batchId, confirm: true, skipDuplicates: true } }))));
    const raceResults = await Promise.all(raceCommits.map((response) => response.json()));
    for (const raceResult of raceResults) for (const clientId of raceResult.importedClientIds ?? []) createdClientIds.add(clientId);
    expect(raceCommits.map((response) => response.status)).toEqual([200, 200]);
    expect(raceResults.reduce((total, result) => total + result.processedRows, 0)).toBe(1);
    expect(await prisma.client.count({ where: { externalLeadId: `${tag}-race` } })).toBe(1);
  });

  it("imports lead-sheet conventions only after a follow-up date is chosen, keeping the original text", async () => {
    const actor = await makeUser("lead-sheet");
    const tag = randomUUID().slice(0, 8);
    const csv = `Lead ID,Business name,Priority,Status,Website,Phone,What to pitch,Next follow-up,Owner\n${tag},Sheet ${tag},A - Call first,Not contacted,Not found,+91 90000 00011; +91 90000 00012,Pitch identity,,${actor.email}`;
    const cookie = await cookieFor(actor.id);
    const previewWith = (body: Record<string, unknown>) => importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv, ...body } }));

    const undated = await (await previewWith({})).json();
    expect(undated.rows[0].errors).toEqual([expect.objectContaining({ code: "NEXT_ACTION_DATE_REQUIRED" })]);
    expect((await previewWith({ defaultNextActionAt: "2000-01-01" })).status).toBe(400);
    expect((await previewWith({ defaultNextActionAt: "2030-02-31" })).status).toBe(400);

    const batch = await (await previewWith({ defaultNextActionAt: "2030-01-15" })).json();
    expect(batch.validRowCount).toBe(1);
    const commit = await importCommitRoute(jsonRequest("/api/clients/import/commit", { method: "POST", cookie, body: { csv, batchId: batch.batchId, confirm: true } }));
    const result = await commit.json();
    expect(result.processedRows).toBe(1);
    const id = result.importedClientIds[0];
    createdClientIds.add(id);
    const { client } = await getClientDetail(prisma, id);
    expect(client).toMatchObject({ stage: "NEW", priority: "HOT", website: null });
    expect(new Date(client.nextActionAt!).toISOString()).toBe("2030-01-14T18:30:00.000Z");
    expect(client.importedDetails).toMatchObject({ Priority: "A - Call first", Status: "Not contacted", Website: "Not found", Phone: "+91 90000 00011; +91 90000 00012" });
    expect(await prisma.contact.count({ where: { clientId: id } })).toBe(2);
  });

  it("shows every row error at once, flags C - Find contact first and serves the header-only template", async () => {
    const actor = await makeUser("import-multi-error");
    const tag = randomUUID().slice(0, 8);
    const csv = [
      "Lead ID,Business name,Website,Priority,Status,Owner,Next Action,Next Action At,Do Not Contact,Do Not Contact Reason,Do Not Contact Confirmed,Contact Name,Contact Email,Contact Phone",
      `${tag}-1,Multi Error,,C - Find contact first,Not contacted,missing@example.test,,,true,,,Asha,valid@example.test,+91 98765 43210`,
      `${tag}-2,,not-a-url,B - Warm,New,,,2030-01-01T10:00:00Z,,,,Asha,bad-email,123456abc`,
    ].join("\n");
    const cookie = await cookieFor(actor.id);
    const preview = await importPreviewRoute(
      jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv } }),
    );
    expect(preview.status).toBe(200);
    const body = await preview.json();
    expect(body.rows[0].flags).toEqual([expect.stringMatching(/find contact first/i)]);
    expect(body.rows[0].errors.map((error: { field: string }) => error.field)).toEqual(
      expect.arrayContaining([
        "ownerEmail",
        "nextAction",
        "nextActionAt",
        "doNotContactReason",
        "doNotContactConfirmed",
      ]),
    );
    expect(body.rows[1].errors.map((error: { field: string }) => error.field)).toEqual(
      expect.arrayContaining(["brandName", "website", "contactEmail", "contactPhone"]),
    );

    const unauth = await importTemplateRoute(jsonRequest("/api/clients/import/template"));
    expect(unauth.status).toBe(401);
    const template = await importTemplateRoute(
      jsonRequest("/api/clients/import/template", { cookie }),
    );
    expect(template.status).toBe(200);
    expect(template.headers.get("content-disposition")).toContain("clients-import-template.csv");
    const parsed = parseCsv(await template.text());
    expect(parsed.rowCount).toBe(0);
    expect(parsed.records).toEqual([[...CSV_IMPORT_FIELDS]]);
  });

  it("previews without client writes, requires duplicate confirmation, commits transactionally and retries idempotently", async () => {
    const actor = await makeUser("importer");
    const tag = randomUUID().slice(0, 8);
    const existingBrand = `Import Duplicate ${tag}`;
    const existing = await makeClient(actor.id, existingBrand);
    const csv = buildCsv(tag, actor.email, existingBrand.toLowerCase());
    const cookie = await cookieFor(actor.id);

    const previewRes = await importPreviewRoute(
      jsonRequest("/api/clients/import/preview", {
        method: "POST",
        cookie,
        body: { csv, sourceName: "clients.csv" },
      }),
    );
    expect(previewRes.status).toBe(200);
    const preview = await previewRes.json();
    expect(preview.rowCount).toBe(4);
    expect(preview.validRowCount).toBe(2);
    expect(preview.errorRowCount).toBe(2);
    expect(preview.duplicateRowCount).toBe(1);
    expect(preview.mapping["Brand Name"]).toBe("brandName");
    const badRow = preview.rows.find((row: { rowNumber: number }) => row.rowNumber === 3);
    expect(badRow.errors[0]).toMatchObject({ field: "website", code: "INVALID_FIELD" });
    const dncRow = preview.rows.find((row: { rowNumber: number }) => row.rowNumber === 5);
    expect(dncRow.errors[0]).toMatchObject({ code: "DNC_CONFIRMATION_REQUIRED" });
    const dupRow = preview.rows.find((row: { rowNumber: number }) => row.rowNumber === 4);
    expect(dupRow.duplicateWarnings[0]).toMatchObject({
      type: "brand",
      clientId: existing.client.id,
    });

    const alphaBrand = `Import Alpha, ${tag}`;
    expect(
      await prisma.client.count({ where: { brandName: alphaBrand } }),
    ).toBe(0);
    expect(
      await prisma.activityLog.count({
        where: { actorId: actor.id, action: "clients.imported" },
      }),
    ).toBe(0);
    const previewBatch = await prisma.importBatch.findUniqueOrThrow({
      where: { id: preview.batchId },
    });
    expect(previewBatch.state).toBe("PENDING");
    const storedMeta = JSON.stringify(previewBatch.sourceMetadata);
    expect(storedMeta).not.toContain(alphaBrand);
    expect(storedMeta).not.toContain("asha@example.test");
    expect(storedMeta).not.toContain("javascript:alert");

    const unconfirmed = await importCommitRoute(
      jsonRequest("/api/clients/import/commit", {
        method: "POST",
        cookie,
        body: { batchId: preview.batchId, csv, confirm: true },
      }),
    );
    expect(unconfirmed.status).toBe(409);
    expect((await unconfirmed.json()).code).toBe("DUPLICATE_WARNING");
    expect(await prisma.client.count({ where: { brandName: alphaBrand } })).toBe(0);
    expect(
      (await prisma.importBatch.findUniqueOrThrow({ where: { id: preview.batchId } })).state,
    ).toBe("PENDING");

    const commit = await importCommitRoute(
      jsonRequest("/api/clients/import/commit", {
        method: "POST",
        cookie,
        body: {
          batchId: preview.batchId,
          csv,
          confirm: true,
          confirmDuplicates: true,
        },
      }),
    );
    expect(commit.status).toBe(200);
    const committed = await commit.json();
    expect(committed.state).toBe("COMPLETED");
    expect(committed.processedRows).toBe(2);
    expect(committed.failedRows).toBe(2);
    expect(committed.importedClientIds).toHaveLength(2);
    expect(committed.retried).toBe(false);
    for (const id of committed.importedClientIds) createdClientIds.add(id);
    expect(committed.errors).toHaveLength(2);

    const alpha = await prisma.client.findFirstOrThrow({
      where: { brandName: alphaBrand, deletedAt: null },
    });
    expect(alpha.clientCode).toMatch(/^CL-\d{4,}$/);
    const alphaDetail = await getClientDetail(prisma, alpha.id);
    expect(alphaDetail.client.services.map((service) => service.key).sort()).toEqual([
      "brand_identity",
      "other",
    ]);
    expect(alphaDetail.client.contacts[0]?.email).toBe("asha@example.test");
    expect(alphaDetail.client.stageHistory).toHaveLength(1);

    const completedBatch = await prisma.importBatch.findUniqueOrThrow({
      where: { id: preview.batchId },
    });
    expect(completedBatch.state).toBe("COMPLETED");
    expect(completedBatch.processedRows).toBe(2);
    expect(completedBatch.failedRows).toBe(2);
    expect(JSON.stringify(completedBatch.errors)).not.toContain("javascript:alert");
    expect(JSON.stringify(completedBatch.sourceMetadata)).not.toContain(alphaBrand);
    const importAudit = await prisma.activityLog.findFirstOrThrow({
      where: { actorId: actor.id, action: "clients.imported", entityType: "ImportBatch" },
    });
    const auditText = JSON.stringify(importAudit.metadata);
    expect(auditText).not.toContain(alphaBrand);
    expect(auditText).not.toContain("asha@example.test");
    expect(auditText).not.toContain("Import Alpha");

    const retry = await importCommitRoute(
      jsonRequest("/api/clients/import/commit", {
        method: "POST",
        cookie,
        body: {
          batchId: preview.batchId,
          csv,
          confirm: true,
          confirmDuplicates: true,
        },
      }),
    );
    expect(retry.status).toBe(200);
    const retried = await retry.json();
    expect(retried.retried).toBe(true);
    expect(retried.importedClientIds).toEqual(committed.importedClientIds);
    expect(await prisma.client.count({ where: { brandName: alphaBrand } })).toBe(1);
    const repeat = await importPreviewRoute(jsonRequest("/api/clients/import/preview", { method: "POST", cookie, body: { csv } }));
    const repeatBatch = await repeat.json();
    const skipped = await importCommitRoute(jsonRequest("/api/clients/import/commit", { method: "POST", cookie, body: { batchId: repeatBatch.batchId, csv, confirm: true, skipDuplicates: true } }));
    expect(skipped.status).toBe(200);
    expect(await skipped.json()).toMatchObject({ state: "COMPLETED", processedRows: 0, skippedRows: 2, failedRows: 2 });
    expect(await prisma.client.count({ where: { brandName: alphaBrand } })).toBe(1);
  });
});

describe("CSV export", () => {
  it("neutralizes formulas, excludes deleted rows, filters/selections, audits and guards auth", async () => {
    const actor = await makeUser("exporter");
    const cookie = await cookieFor(actor.id);
    const tag = randomUUID();
    const active = await makeClient(actor.id, `Export Active ${tag}`, {
      nextAction: "@SUM(A1:A2)",
      contacts: [{ name: "Export Contact", email: "export@example.test", isPrimary: true }],
      services: [{ key: "brand_identity" }],
    });
    const won = await makeClient(actor.id, `Export Won ${tag}`, {
      stage: "WON",
      nextAction: null,
      nextActionAt: null,
    });
    const deleted = await makeClient(actor.id, `Export Deleted ${tag}`);
    await prisma.client.update({
      where: { id: deleted.client.id },
      data: { deletedAt: new Date(), deletedById: actor.id },
    });

    const unauth = await exportRoute(
      jsonRequest(`/api/clients/export?search=${encodeURIComponent(tag)}`),
    );
    expect(unauth.status).toBe(401);

    const filtered = await exportRoute(
      jsonRequest(`/api/clients/export?scope=filtered&search=${encodeURIComponent(tag)}`, {
        cookie,
      }),
    );
    expect(filtered.status).toBe(200);
    expect(filtered.headers.get("content-type")).toContain("text/csv");
    expect(filtered.headers.get("cache-control")).toContain("no-store");
    expect(filtered.headers.get("content-disposition")).toContain("attachment");
    const csvText = await filtered.text();
    expect(csvText).toContain(`Export Active ${tag}`);
    expect(csvText).toContain(`Export Won ${tag}`);
    expect(csvText).not.toContain(`Export Deleted ${tag}`);
    expect(csvText).toContain("'@SUM(A1:A2)");
    expect(csvText.split("\r\n")[0]).toContain("Client ID,Brand Name");
    expect(csvText).toContain("export@example.test");

    const wonOnly = await exportRoute(
      jsonRequest(
        `/api/clients/export?scope=filtered&stage=WON&search=${encodeURIComponent(tag)}`,
        { cookie },
      ),
    );
    const wonCsv = await wonOnly.text();
    expect(wonCsv).toContain(`Export Won ${tag}`);
    expect(wonCsv).not.toContain(`Export Active ${tag}`);

    const openOnly = await exportRoute(
      jsonRequest(
        `/api/clients/export?scope=filtered&view=open&search=${encodeURIComponent(tag)}`,
        { cookie },
      ),
    );
    expect(openOnly.status).toBe(200);
    const openCsv = await openOnly.text();
    expect(openCsv).toContain(`Export Active ${tag}`);
    expect(openCsv).not.toContain(`Export Won ${tag}`);
    expect(openCsv).not.toContain(`Export Deleted ${tag}`);

    const selected = await exportRoute(
      jsonRequest(
        `/api/clients/export?scope=selected&ids=${encodeURIComponent(`${active.client.id},${deleted.client.id}`)}`,
        { cookie },
      ),
    );
    expect(selected.status).toBe(200);
    const selectedCsv = await selected.text();
    expect(selectedCsv).toContain(`Export Active ${tag}`);
    expect(selectedCsv).not.toContain(`Export Deleted ${tag}`);
    expect(selectedCsv).not.toContain(`Export Won ${tag}`);

    const workspace = await exportRoute(
      jsonRequest("/api/clients/export?scope=workspace", { cookie }),
    );
    expect(workspace.status).toBe(200);
    const workspaceCsv = await workspace.text();
    expect(workspaceCsv).toContain(`Export Active ${tag}`);
    expect(workspaceCsv).not.toContain(`Export Deleted ${tag}`);

    const missingIds = await exportRoute(
      jsonRequest("/api/clients/export?scope=selected", { cookie }),
    );
    expect(missingIds.status).toBe(400);
    expect((await missingIds.json()).code).toBe("INVALID_INPUT");

    const audits = await prisma.activityLog.findMany({
      where: { actorId: actor.id, action: "clients.exported", entityType: "Export" },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.length).toBe(5);
    expect(audits[0]?.metadata).toMatchObject({ scope: "filtered", sort: "createdAt" });
    expect(JSON.stringify(audits.map((row) => row.metadata))).not.toContain("Export Active");
    expect(JSON.stringify(audits.map((row) => row.metadata))).not.toContain("export@example.test");
    expect(won.client.id).toBeTruthy();
  });
});


describe("shared general notes and follow-up completion", () => {
  it("shares notes, guards edits and completes the current follow-up with a new action", async () => {
    const a = await makeUser("notes-a");
    const b = await makeUser("notes-b");
    const { client } = await makeClient(a.id, `Notes ${randomUUID()}`);
    const note = await createNote(prisma, { userId: a.id }, { clientId: client.id, body: "Synthetic note" });
    expect((await listNotes(prisma, client.id)).notes[0].author.name).toBe(a.name);
    await updateNote(prisma, { userId: b.id }, note.id, { body: "Edited by colleague", expectedVersion: 0 });
    await expect(updateNote(prisma, { userId: a.id }, note.id, { body: "Stale", expectedVersion: 0 })).rejects.toMatchObject({ code: "STALE_VERSION" });
    await softDeleteWork(prisma, { userId: b.id }, "GeneralNote", note.id, 1);
    expect((await listNotes(prisma, client.id)).total).toBe(0);
    await restoreWork(prisma, { userId: a.id }, "GeneralNote", note.id, 2);
    expect((await listNotes(prisma, client.id)).notes[0].body).toBe("Edited by colleague");
    const detail = await updateClient(prisma, { userId: b.id }, client.id, { expectedVersion: client.version, nextAction: "Send recap", nextActionAt: new Date(IMPORT_FUTURE_ISO) }, { completeFollowUp: true });
    expect(detail.client.nextAction).toBe("Send recap");
    const calendar = await getCalendar(prisma, { userId: a.id }, { from: new Date("2029-12-31T00:00:00Z"), to: new Date("2030-01-03T00:00:00Z"), clientId: client.id });
    expect(calendar.items).toContainEqual(expect.objectContaining({ kind: "followup", clientId: client.id, startsAt: new Date(IMPORT_FUTURE_ISO) }));
    expect(await prisma.followUpCompletion.count({ where: { clientId: client.id, actorId: b.id } })).toBe(1);
    expect(detail.client.activity.map((entry) => entry.action)).toContain("note.updated");
    await expect(updateClient(prisma, { userId: a.id }, client.id, { expectedVersion: client.version, nextAction: "Duplicate", nextActionAt: new Date(IMPORT_FUTURE_ISO) }, { completeFollowUp: true })).rejects.toMatchObject({ code: "STALE_VERSION" });
    expect(await prisma.followUpCompletion.count({ where: { clientId: client.id } })).toBe(1);
  });
});
