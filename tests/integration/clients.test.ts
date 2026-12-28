import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import {
  DEFAULT_OWNER_EMAIL,
  contactCreateSchema,
  createClientSchema,
  listClientsQuerySchema,
  updateClientSchema,
  contactUpdateSchema,
} from "@/lib/validation/clients";
import {
  ClientServiceError,
  createClient,
  createContact,
  deleteContact,
  ensureServiceCatalog,
  getClientDetail,
  listClients,
  listServices,
  updateClient,
  updateContact,
} from "@/server/services/clients";
import { issueSession } from "@/server/auth/session";
import { sessionCookieName, shouldUseSecureCookie } from "@/server/auth/config";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import { GET as listRoute, POST as createRoute } from "@/app/api/clients/route";
import { GET as detailRoute, PATCH as patchRoute } from "@/app/api/clients/[id]/route";
import { POST as contactCreateRoute } from "@/app/api/clients/[id]/contacts/route";
import {
  DELETE as contactDeleteRoute,
  PATCH as contactPatchRoute,
} from "@/app/api/clients/[id]/contacts/[contactId]/route";
import { deleteDeliveryRows } from "./helpers/delivery-cleanup";

vi.mock("@/server/db", () => ({
  getPrismaClient: async () =>
    (globalThis as { __clientsTestPrisma?: unknown }).__clientsTestPrisma,
  resolveRuntimeDatabaseUrl: async () => "",
  createPrismaClient: () => {
    throw new Error("Runtime Prisma client is not used in integration tests.");
  },
}));

const TEST_SECRET = "test-only-clients-secret-0123456789abcdef0123456789abcdef";
const FIXED_NOW = new Date("2026-12-27T10:00:00.000Z");
const FUTURE_ISO = "2027-01-05T10:00:00.000Z";

let databaseUrl: string;
let prisma: NodePrismaClient;
const createdUserIds = new Set<string>();
const createdClientIds = new Set<string>();

async function makeUser(
  label: string,
  overrides: { email?: string; state?: "ACTIVE" | "PENDING" | "INACTIVE"; timezone?: string } = {},
) {
  const user = await prisma.user.create({
    data: {
      email: overrides.email ?? `it-clients-${label}-${randomUUID()}@example.test`,
      name: "Synthetic Clients Admin",
      role: "ADMIN",
      state: overrides.state ?? "ACTIVE",
      timezone: overrides.timezone ?? "Asia/Kolkata",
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
  const activityClauses: Array<Record<string, unknown>> = [];
  if (clientIds.length > 0 || contactIds.length > 0) {
    activityClauses.push({ entityId: { in: [...clientIds, ...contactIds] } });
  }
  if (userIds.length > 0) activityClauses.push({ actorId: { in: userIds } });
  if (activityClauses.length > 0) {
    await prisma.activityLog.deleteMany({ where: { OR: activityClauses } });
  }
  if (clientIds.length > 0) {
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
  (globalThis as { __clientsTestPrisma?: unknown }).__clientsTestPrisma = prisma;
});

afterEach(async () => {
  await cleanupAll();
});

afterAll(async () => {
  await cleanupAll();
  if (prisma) await prisma.$disconnect();
});

function apiContext(params: { id: string; contactId: string }): {
  params: Promise<{ id: string; contactId: string }>;
};
function apiContext(params: { id: string }): { params: Promise<{ id: string }> };
function apiContext(params: { id: string; contactId?: string }) {
  return { params: Promise.resolve(params) };
}

async function cookieFor(userId: string) {
  const name = sessionCookieName(shouldUseSecureCookie());
  const session = await issueSession(prisma, { userId, secret: TEST_SECRET, salt: name });
  return `${name}=${session.token}`;
}

function jsonRequest(
  path: string,
  options: { method?: string; cookie?: string; body?: unknown; origin?: string; contentType?: string } = {},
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

describe("client code allocation", () => {
  it("allocates monotonic unique client codes for concurrent creates", async () => {
    const actor = await makeUser("codes");
    const before = await prisma.clientCodeSequence.findUnique({ where: { id: "client" } });
    const beforeValue = before?.lastValue ?? 0;
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        makeClient(actor.id, `Concurrent Brand ${index} ${randomUUID()}`),
      ),
    );
    const codes = results.map((result) => result.client.clientCode).sort();
    expect(new Set(codes).size).toBe(6);
    expect(codes).toEqual([
      `CL-${String(beforeValue + 1).padStart(4, "0")}`,
      `CL-${String(beforeValue + 2).padStart(4, "0")}`,
      `CL-${String(beforeValue + 3).padStart(4, "0")}`,
      `CL-${String(beforeValue + 4).padStart(4, "0")}`,
      `CL-${String(beforeValue + 5).padStart(4, "0")}`,
      `CL-${String(beforeValue + 6).padStart(4, "0")}`,
    ]);
    const after = await prisma.clientCodeSequence.findUniqueOrThrow({ where: { id: "client" } });
    expect(after.lastValue).toBe(beforeValue + 6);
  });
});

describe("owner, brand, service and open-stage invariants", () => {
  it("defaults to active Navleen, rejects inactive owners and requires active owner fallback", async () => {
    const actor = await makeUser("owner", { timezone: "Asia/Kolkata" });
    const navleen = await makeUser("navleen", { email: DEFAULT_OWNER_EMAIL });
    const inactive = await makeUser("inactive-owner", { state: "INACTIVE" });
    const { client } = await makeClient(actor.id, `Default Owner ${randomUUID()}`, {
      ownerId: undefined,
    });
    expect(client.owner.id).toBe(navleen.id);
    expect(client.owner.email).toBe(DEFAULT_OWNER_EMAIL);

    await expect(
      makeClient(actor.id, `Inactive Owner ${randomUUID()}`, { ownerId: inactive.id }),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_OWNER" });
  });

  it("requires brand and open-stage next action/date, and manages the service catalog idempotently", async () => {
    const actor = await makeUser("invariants");
    expect(() => createClientSchema.parse({ brandName: "  " })).toThrow();

    const missingAction = createClientSchema.parse({
      brandName: `No Action ${randomUUID()}`,
      ownerId: actor.id,
    });
    await expect(
      createClient(prisma, { userId: actor.id }, missingAction, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ status: 400, code: "NEXT_ACTION_REQUIRED" });

    const missingDate = createClientSchema.parse({
      brandName: `No Date ${randomUUID()}`,
      ownerId: actor.id,
      nextAction: "Call",
    });
    await expect(
      createClient(prisma, { userId: actor.id }, missingDate, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ status: 400, code: "NEXT_ACTION_DATE_REQUIRED" });

    const firstCatalog = await listServices(prisma);
    const secondCatalog = await listServices(prisma);
    expect(firstCatalog.map((service) => service.key)).toEqual([
      "brand_identity",
      "digital_experiences",
      "creative_direction",
      "other",
    ]);
    expect(secondCatalog).toHaveLength(4);
    expect(await prisma.service.count({ where: { key: { in: ["brand_identity"] } } })).toBe(1);

    const { client } = await makeClient(actor.id, `Services ${randomUUID()}`, {
      services: [
        { key: "brand_identity" },
        { key: "other", otherDetail: "Naming workshop" },
      ],
    });
    expect(client.services.map((service) => service.key)).toEqual(["brand_identity", "other"]);
    expect(client.services[1]?.otherDetail).toBe("Naming workshop");

    const missingOtherDetail = createClientSchema.parse({
      brandName: `Other Missing ${randomUUID()}`,
      ownerId: actor.id,
      nextAction: "Call",
      nextActionAt: FUTURE_ISO,
      services: [{ key: "other" }],
    });
    await expect(
      createClient(prisma, { userId: actor.id }, missingOtherDetail, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ code: "SERVICE_OTHER_DETAIL_REQUIRED" });

    const duplicateService = createClientSchema.parse({
      brandName: `Duplicate Service ${randomUUID()}`,
      ownerId: actor.id,
      nextAction: "Call",
      nextActionAt: FUTURE_ISO,
      services: [{ key: "brand_identity" }, { key: "brand_identity" }],
    });
    await expect(
      createClient(prisma, { userId: actor.id }, duplicateService, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ code: "DUPLICATE_SERVICE" });
  });
});

describe("duplicate warnings and explicit override", () => {
  it("warns on normalized brand/phone/email across active clients and allows confirmed override", async () => {
    const actor = await makeUser("duplicates");
    const tag = randomUUID();
    const first = await makeClient(actor.id, `  Acme   Studio ${tag} `, {
      contacts: [
        {
          name: "Asha Rao",
          email: "ASHA@Example.Test",
          phone: "+91 98765 43210",
          isPrimary: true,
        },
      ],
    });

    const duplicateInput = createClientSchema.parse({
      brandName: `acme studio ${tag}`,
      ownerId: actor.id,
      nextAction: "Call",
      nextActionAt: FUTURE_ISO,
    });
    await expect(
      createClient(prisma, { userId: actor.id }, duplicateInput, { now: FIXED_NOW }),
    ).rejects.toMatchObject({
      status: 409,
      code: "DUPLICATE_WARNING",
      details: {
        duplicateWarnings: [
          expect.objectContaining({
            type: "brand",
            normalizedValue: `acme studio ${tag}`,
            clientId: first.client.id,
          }),
        ],
      },
    });

    const overrideInput = createClientSchema.parse({
      brandName: `ACME STUDIO ${tag}`,
      ownerId: actor.id,
      nextAction: "Call",
      nextActionAt: FUTURE_ISO,
      confirmDuplicate: true,
      contacts: [{ name: "Second Contact", phone: "(+91) 98765-43210", email: "asha@example.test" }],
    });
    const second = await createClient(prisma, { userId: actor.id }, overrideInput, {
      now: FIXED_NOW,
    });
    createdClientIds.add(second.client.id);
    expect(second.client.clientCode).not.toBe(first.client.clientCode);
    const detail = await getClientDetail(prisma, second.client.id);
    const storedContact = await prisma.contact.findFirstOrThrow({
      where: { clientId: second.client.id, deletedAt: null },
    });
    expect(storedContact.normalizedPhone).toBe("919876543210");
    expect(storedContact.normalizedEmail).toBe("asha@example.test");
    expect(detail.client.contacts[0]?.email).toBe("asha@example.test");

    const warnContact = contactCreateSchema.parse({
      name: "Duplicate Contact",
      email: "ASHA@example.test",
      phone: "+91 (98765) 43210",
    });
    await expect(
      createContact(prisma, { userId: actor.id }, second.client.id, warnContact),
    ).rejects.toMatchObject({
      status: 409,
      code: "DUPLICATE_WARNING",
    });

    const confirmedContact = contactCreateSchema.parse({
      name: "Duplicate Contact",
      email: "ASHA@example.test",
      phone: "+91 (98765) 43210",
      confirmDuplicate: true,
    });
    const createdContact = await createContact(
      prisma,
      { userId: actor.id },
      second.client.id,
      confirmedContact,
    );
    expect(createdContact.contact.email).toBe("asha@example.test");

    const warnUpdate = contactUpdateSchema.parse({
      expectedVersion: createdContact.contact.version,
      phone: "+91 90000 00000",
    });
    // Changing to a new phone is not a duplicate; first make another client own it.
    const third = await makeClient(actor.id, `Third ${tag}`, {
      contacts: [{ name: "Third Contact", phone: "+91 90000 00000", isPrimary: true }],
    });
    await expect(
      updateContact(
        prisma,
        { userId: actor.id },
        second.client.id,
        createdContact.contact.id,
        warnUpdate,
      ),
    ).rejects.toMatchObject({ status: 409, code: "DUPLICATE_WARNING" });
    expect(third.client.id).toBeTruthy();
    const overrideUpdate = contactUpdateSchema.parse({
      expectedVersion: createdContact.contact.version,
      phone: "+91 90000 00000",
      confirmDuplicate: true,
    });
    const updated = await updateContact(
      prisma,
      { userId: actor.id },
      second.client.id,
      createdContact.contact.id,
      overrideUpdate,
    );
    expect(updated.contact.phone).toBe("+91 90000 00000");
  });
});

describe("stage transitions, stale edits, DNC and list views", () => {
  it("enforces Nurture/Lost rules, records stage history and CAS rejects stale edits", async () => {
    const actor = await makeUser("stages");
    const { client } = await makeClient(actor.id, `Stages ${randomUUID()}`);

    const nurturePast = updateClientSchema.parse({
      expectedVersion: 0,
      stage: "NURTURE",
      nextAction: "Check back",
      nextActionAt: "2026-12-27T09:00:00.000Z",
    });
    await expect(
      updateClient(prisma, { userId: actor.id }, client.id, nurturePast, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ code: "NURTURE_DATE_FUTURE" });

    const nurtureFuture = updateClientSchema.parse({
      expectedVersion: 0,
      stage: "NURTURE",
      nextAction: "Check back",
      nextActionAt: "2026-12-28T09:00:00.000Z",
    });
    const nurted = await updateClient(
      prisma,
      { userId: actor.id },
      client.id,
      nurtureFuture,
      { now: FIXED_NOW },
    );
    expect(nurted.client.stage).toBe("NURTURE");
    expect(nurted.client.version).toBe(1);
    expect(nurted.client.stageHistory.some((entry) => entry.toStage === "NURTURE")).toBe(true);

    const lostNoReason = updateClientSchema.parse({ expectedVersion: 1, stage: "LOST" });
    await expect(
      updateClient(prisma, { userId: actor.id }, client.id, lostNoReason, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ code: "LOST_REASON_REQUIRED" });

    const lostOtherNoDetail = updateClientSchema.parse({
      expectedVersion: 1,
      stage: "LOST",
      lostReason: "OTHER",
    });
    await expect(
      updateClient(prisma, { userId: actor.id }, client.id, lostOtherNoDetail, {
        now: FIXED_NOW,
      }),
    ).rejects.toMatchObject({ code: "LOST_REASON_DETAIL_REQUIRED" });

    const lostOther = updateClientSchema.parse({
      expectedVersion: 1,
      stage: "LOST",
      lostReason: "OTHER",
      lostReasonDetail: "In-house team",
      stageReason: "Budget decision",
    });
    const lost = await updateClient(prisma, { userId: actor.id }, client.id, lostOther, {
      now: FIXED_NOW,
    });
    expect(lost.client.stage).toBe("LOST");
    expect(lost.client.lostReason).toBe("OTHER");
    expect(lost.client.lostReasonDetail).toBe("In-house team");
    expect(lost.client.version).toBe(2);
    expect(lost.client.stageHistory[0]).toMatchObject({
      fromStage: "NURTURE",
      toStage: "LOST",
      reason: "OTHER: In-house team — Budget decision",
      changedBy: { id: actor.id },
    });

    const stale = updateClientSchema.parse({ expectedVersion: 1, priority: "HOT" });
    await expect(
      updateClient(prisma, { userId: actor.id }, client.id, stale, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_VERSION", details: { currentVersion: 2 } });

    const afterStale = await getClientDetail(prisma, client.id);
    expect(afterStale.client.priority).not.toBe("HOT");

    const won = updateClientSchema.parse({
      expectedVersion: 2,
      stage: "WON",
      lostReason: null,
      lostReasonDetail: null,
      nextAction: null,
      nextActionAt: null,
    });
    const closed = await updateClient(prisma, { userId: actor.id }, client.id, won, {
      now: FIXED_NOW,
    });
    expect(closed.client.stage).toBe("WON");
    expect(closed.client.lostReason).toBeNull();
    expect(closed.client.nextAction).toBeNull();
    const historicalLost = closed.client.stageHistory.find((entry) => entry.toStage === "LOST");
    expect(historicalLost?.reason).toBe("OTHER: In-house team — Budget decision");
  });

  it("requires explicit DNC reason/confirmation, audits changes and never silently removes", async () => {
    const actor = await makeUser("dnc");
    const { client } = await makeClient(actor.id, `DNC ${randomUUID()}`);

    const enableNoReason = updateClientSchema.parse({ expectedVersion: 0, doNotContact: true });
    await expect(
      updateClient(prisma, { userId: actor.id }, client.id, enableNoReason, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ code: "DNC_REASON_REQUIRED" });

    const enableNoConfirm = updateClientSchema.parse({
      expectedVersion: 0,
      doNotContact: true,
      doNotContactReason: "Asked not to be called",
    });
    await expect(
      updateClient(prisma, { userId: actor.id }, client.id, enableNoConfirm, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ code: "DNC_CONFIRMATION_REQUIRED" });

    const enabledInput = updateClientSchema.parse({
      expectedVersion: 0,
      doNotContact: true,
      doNotContactReason: "Asked not to be called",
      doNotContactConfirmed: true,
    });
    const enabled = await updateClient(prisma, { userId: actor.id }, client.id, enabledInput, {
      now: FIXED_NOW,
    });
    expect(enabled.client.doNotContact).toBe(true);
    expect(enabled.client.doNotContactReason).toBe("Asked not to be called");

    const removeNoReason = updateClientSchema.parse({
      expectedVersion: 1,
      doNotContact: false,
      doNotContactConfirmed: true,
    });
    await expect(
      updateClient(prisma, { userId: actor.id }, client.id, removeNoReason, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ code: "DNC_REASON_REQUIRED" });
    const stillBlocked = await getClientDetail(prisma, client.id);
    expect(stillBlocked.client.doNotContact).toBe(true);

    const removeNoConfirm = updateClientSchema.parse({
      expectedVersion: 1,
      doNotContact: false,
      doNotContactReason: "Client confirmed outreach is welcome",
    });
    await expect(
      updateClient(prisma, { userId: actor.id }, client.id, removeNoConfirm, { now: FIXED_NOW }),
    ).rejects.toMatchObject({ code: "DNC_CONFIRMATION_REQUIRED" });

    const removedInput = updateClientSchema.parse({
      expectedVersion: 1,
      doNotContact: false,
      doNotContactReason: "Client confirmed outreach is welcome",
      doNotContactConfirmed: true,
    });
    const removed = await updateClient(prisma, { userId: actor.id }, client.id, removedInput, {
      now: FIXED_NOW,
    });
    expect(removed.client.doNotContact).toBe(false);
    expect(removed.client.doNotContactReason).toBeNull();

    const dncAudits = await prisma.activityLog.findMany({
      where: { entityType: "Client", entityId: client.id, action: "client.do_not_contact_changed" },
      orderBy: { createdAt: "asc" },
    });
    expect(dncAudits).toHaveLength(2);
    expect(dncAudits[0]?.metadata).toMatchObject({
      doNotContact: true,
      reason: "Asked not to be called",
      confirmed: true,
    });
    expect(dncAudits[1]?.metadata).toMatchObject({
      doNotContact: false,
      reason: "Client confirmed outreach is welcome",
      confirmed: true,
    });
  });

  it("filters by actor-timezone calendar day, overdue excludes closed, and supports search/sort/pagination", async () => {
    const actor = await makeUser("views", { timezone: "Asia/Kolkata" });
    const tag = randomUUID();
    const openOverdue = await makeClient(actor.id, `Overdue Open ${tag}`, {
      nextActionAt: "2026-12-26T10:00:00.000Z",
    });
    const openToday = await makeClient(actor.id, `Today Open ${tag}`, {
      nextActionAt: "2026-12-27T05:00:00.000Z",
    });
    const openTomorrow = await makeClient(actor.id, `Tomorrow Open ${tag}`, {
      nextActionAt: "2026-12-27T19:00:00.000Z",
    });
    const closedLost = await makeClient(actor.id, `Lost Closed ${tag}`, {
      stage: "LOST",
      lostReason: "BUDGET",
      nextAction: null,
      nextActionAt: "2026-12-26T10:00:00.000Z",
      priority: "HOT",
    });

    const baseQuery = { ownerId: actor.id, search: tag, pageSize: "50" };
    const overdue = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({ ...baseQuery, view: "overdue" }),
      { now: FIXED_NOW },
    );
    expect(overdue.items.map((item) => item.id)).toEqual([openOverdue.client.id]);

    const today = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({ ...baseQuery, view: "today" }),
      { now: FIXED_NOW },
    );
    expect(today.items.map((item) => item.id)).toEqual([openToday.client.id]);

    const hot = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({ ...baseQuery, view: "hot" }),
      { now: FIXED_NOW },
    );
    expect(hot.items.map((item) => item.id)).toEqual([closedLost.client.id]);

    const openOnly = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({ ...baseQuery, view: "open", sort: "brandName", order: "asc" }),
      { now: FIXED_NOW },
    );
    expect(openOnly.items.map((item) => item.id)).toEqual([
      openOverdue.client.id,
      openToday.client.id,
      openTomorrow.client.id,
    ]);
    expect(openOnly.items.some((item) => item.id === closedLost.client.id)).toBe(false);

    const all = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({
        ...baseQuery,
        view: "all",
        sort: "brandName",
        order: "asc",
        pageSize: "2",
        page: "1",
      }),
      { now: FIXED_NOW },
    );
    expect(all.total).toBe(4);
    expect(all.pageSize).toBe(2);
    expect(all.totalPages).toBe(2);
    expect(all.items).toHaveLength(2);
    expect(all.items.map((item) => item.id)).toEqual([closedLost.client.id, openOverdue.client.id]);

    const paged = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({
        ...baseQuery,
        view: "all",
        sort: "brandName",
        order: "asc",
        pageSize: "2",
        page: "2",
      }),
      { now: FIXED_NOW },
    );
    expect(paged.items.map((item) => item.id)).toEqual([
      openToday.client.id,
      openTomorrow.client.id,
    ]);

    // Team input filter requires an eligible, non-deleted call log flag.
    const contactResult = await createContact(
      prisma,
      { userId: actor.id },
      openToday.client.id,
      contactCreateSchema.parse({ name: "Today Contact", isPrimary: true }),
    );
    await prisma.callLog.create({
      data: {
        clientId: openToday.client.id,
        contactId: contactResult.contact.id,
        authorId: actor.id,
        calledAt: FIXED_NOW,
        outcome: "INTERESTED",
        needsTeamInput: true,
      },
    });
    const teamInput = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({ ...baseQuery, view: "team-input" }),
      { now: FIXED_NOW },
    );
    expect(teamInput.items.map((item) => item.id)).toEqual([openToday.client.id]);
    expect(teamInput.items[0]?.needsTeamInput).toBe(true);
  });
});

describe("contacts integrity and deleted exclusion", () => {
  it("keeps contacts scoped to their client, maintains exactly one active primary and enforces CAS", async () => {
    const actor = await makeUser("contacts");
    const otherActor = await makeUser("contacts-other");
    const tag = randomUUID();
    const { client } = await makeClient(actor.id, `Contacts ${tag}`, {
      contacts: [
        { name: "Primary One", email: "one@example.test", isPrimary: true },
        { name: "Second Two", email: "two@example.test", isPrimary: false },
      ],
    });
    expect(client.contacts).toHaveLength(2);
    expect(client.contacts.filter((contact) => contact.isPrimary)).toHaveLength(1);
    expect(client.contacts[0]?.isPrimary).toBe(true);
    expect(client.primaryContact?.name).toBe("Primary One");

    const first = client.contacts.find((contact) => contact.name === "Primary One")!;
    const second = client.contacts.find((contact) => contact.name === "Second Two")!;

    const promoted = await updateContact(
      prisma,
      { userId: actor.id },
      client.id,
      second.id,
      contactUpdateSchema.parse({ expectedVersion: second.version, isPrimary: true }),
    );
    expect(promoted.contact.isPrimary).toBe(true);
    expect(promoted.primaryContactId).toBe(second.id);
    expect(promoted.clientVersion).toBeGreaterThan(client.version);

    const detailAfterPromote = await getClientDetail(prisma, client.id);
    expect(detailAfterPromote.client.contacts.filter((contact) => contact.isPrimary)).toHaveLength(1);
    expect(detailAfterPromote.client.primaryContactId).toBe(second.id);

    const demotePrimary = contactUpdateSchema.parse({
      expectedVersion: promoted.contact.version,
      isPrimary: false,
    });
    await expect(
      updateContact(prisma, { userId: actor.id }, client.id, second.id, demotePrimary),
    ).rejects.toMatchObject({ code: "PRIMARY_CONTACT_REQUIRED" });

    const staleContact = contactUpdateSchema.parse({
      expectedVersion: second.version,
      name: "Stale Edit",
    });
    await expect(
      updateContact(prisma, { userId: actor.id }, client.id, second.id, staleContact),
    ).rejects.toMatchObject({
      status: 409,
      code: "STALE_VERSION",
      details: { currentVersion: promoted.contact.version },
    });

    // Cross-client attempts must fail, even for another active admin.
    const otherClient = await makeClient(actor.id, `Other Contacts ${tag}`, {
      contacts: [{ name: "Foreign Contact", isPrimary: true }],
    });
    const foreign = otherClient.client.contacts[0]!;
    await expect(
      updateContact(
        prisma,
        { userId: otherActor.id },
        client.id,
        foreign.id,
        contactUpdateSchema.parse({ expectedVersion: foreign.version, name: "Hijack" }),
      ),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    const currentSecond = (await getClientDetail(prisma, client.id)).client.contacts.find(
      (contact) => contact.id === second.id,
    )!;
    const deletedPrimary = await deleteContact(
      prisma,
      { userId: actor.id },
      client.id,
      second.id,
      { expectedVersion: currentSecond.version },
    );
    expect(deletedPrimary.primaryContactId).toBe(first.id);

    const detailAfterDelete = await getClientDetail(prisma, client.id);
    expect(detailAfterDelete.client.contacts.map((contact) => contact.id)).toEqual([first.id]);
    expect(detailAfterDelete.client.primaryContactId).toBe(first.id);
    expect(detailAfterDelete.client.primaryContact?.name).toBe("Primary One");

    const deletedLast = await deleteContact(
      prisma,
      { userId: actor.id },
      client.id,
      first.id,
      { expectedVersion: detailAfterDelete.client.contacts[0]!.version },
    );
    expect(deletedLast.primaryContactId).toBeNull();
    const emptyDetail = await getClientDetail(prisma, client.id);
    expect(emptyDetail.client.contacts).toEqual([]);
    expect(emptyDetail.client.primaryContactId).toBeNull();
    expect(emptyDetail.client.primaryContact).toBeNull();
  });

  it("excludes soft-deleted clients and contacts from detail, list, search and duplicate checks", async () => {
    const actor = await makeUser("deleted");
    const tag = randomUUID();
    const { client } = await makeClient(actor.id, `Deleted Brand ${tag}`, {
      contacts: [{ name: "Active Contact", isPrimary: true }],
    });
    await prisma.contact.create({
      data: {
        clientId: client.id,
        name: "Deleted Contact",
        deletedAt: new Date(),
        deletedById: actor.id,
      },
    });
    const detail = await getClientDetail(prisma, client.id);
    expect(detail.client.contacts.map((contact) => contact.name)).toEqual(["Active Contact"]);

    await prisma.client.update({
      where: { id: client.id },
      data: { deletedAt: new Date(), deletedById: actor.id },
    });
    await expect(getClientDetail(prisma, client.id)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    const list = await listClients(
      prisma,
      { userId: actor.id },
      listClientsQuerySchema.parse({ search: tag, pageSize: "50" }),
      { now: FIXED_NOW },
    );
    expect(list.items.some((item) => item.id === client.id)).toBe(false);

    // The deleted client no longer blocks a new brand with the same normalized name.
    const replacement = await makeClient(actor.id, `Deleted Brand ${tag}`);
    expect(replacement.client.id).not.toBe(client.id);
  });
});

describe("client API endpoints", () => {
  it("guards auth/origin/content-type, returns safe shapes and supports shared admin access", async () => {
    const actorA = await makeUser("api-a");
    const actorB = await makeUser("api-b");
    const cookieA = await cookieFor(actorA.id);
    const cookieB = await cookieFor(actorB.id);
    const tag = randomUUID();

    const unauth = await listRoute(jsonRequest("/api/clients"));
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toMatchObject({ code: "UNAUTHENTICATED" });

    const crossOrigin = await createRoute(
      jsonRequest("/api/clients", {
        method: "POST",
        cookie: cookieA,
        origin: "http://evil.example",
        body: { brandName: "Should Not Save" },
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const nonJson = await createRoute(
      jsonRequest("/api/clients", {
        method: "POST",
        cookie: cookieA,
        contentType: "text/plain",
        body: { brandName: "Should Not Save" },
      }),
    );
    expect(nonJson.status).toBe(415);

    const invalid = await createRoute(
      jsonRequest("/api/clients", {
        method: "POST",
        cookie: cookieA,
        body: {
          brandName: " ",
          ownerId: actorA.id,
          nextAction: "Call",
          nextActionAt: FUTURE_ISO,
        },
      }),
    );
    expect(invalid.status).toBe(400);
    const invalidBody = await invalid.json();
    expect(invalidBody).toMatchObject({ code: "INVALID_INPUT" });
    expect(invalidBody.issues?.[0]?.path).toBe("brandName");

    const created = await createRoute(
      jsonRequest("/api/clients", {
        method: "POST",
        cookie: cookieA,
        body: {
          brandName: `  API Brand ${tag} `,
          ownerId: actorA.id,
          estimatedValue: "12500.5",
          currency: "INR",
          nextAction: "Intro call",
          nextActionAt: FUTURE_ISO,
          contacts: [
            { name: "API Contact", email: "API@Example.Test", phone: "+91 90000 12345" },
          ],
          services: [{ key: "brand_identity" }],
        },
      }),
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toContain("no-store");
    const createdBody = await created.json();
    createdClientIds.add(createdBody.client.id);
    const firstClient = createdBody.client;
    expect(firstClient.brandName).toBe(`API Brand ${tag}`);
    expect(firstClient.estimatedValue).toEqual(expect.any(String));
    expect(Number(firstClient.estimatedValue)).toBe(12500.5);
    expect(firstClient.contacts[0]).toMatchObject({
      name: "API Contact",
      email: "api@example.test",
      isPrimary: true,
    });
    expect(firstClient.services[0].key).toBe("brand_identity");
    expect(JSON.stringify(createdBody)).not.toContain("passwordHash");
    const auditRows = await prisma.activityLog.findMany({
      where: {
        entityId: {
          in: [firstClient.id, ...firstClient.contacts.map((contact: { id: string }) => contact.id)],
        },
      },
    });
    const auditActions = auditRows.map((row) => row.action);
    expect(auditActions).toContain("client.created");
    expect(auditActions).toContain("contact.created");
    const auditText = JSON.stringify(auditRows.map((row) => row.metadata ?? null));
    expect(auditText).not.toContain("api@example.test");
    expect(auditText).not.toContain("9000012345");
    expect(auditText).not.toContain("passwordHash");

    // A second active admin can read and edit the shared client.
    const detailByB = await detailRoute(
      jsonRequest(`/api/clients/${firstClient.id}`, { cookie: cookieB }),
      apiContext({ id: firstClient.id }),
    );
    expect(detailByB.status).toBe(200);
    const detailBody = await detailByB.json();
    expect(detailBody.client.id).toBe(firstClient.id);
    expect(detailBody.client.owner).not.toHaveProperty("passwordHash");
    expect(detailBody.client.owner).not.toHaveProperty("passwordHash");
    expect(detailBody.client.activity.length).toBeGreaterThan(0);

    const patched = await patchRoute(
      jsonRequest(`/api/clients/${firstClient.id}`, {
        method: "PATCH",
        cookie: cookieB,
        body: { expectedVersion: 0, priority: "HOT" },
      }),
      apiContext({ id: firstClient.id }),
    );
    expect(patched.status).toBe(200);
    const patchedBody = await patched.json();
    expect(patchedBody.client.priority).toBe("HOT");
    expect(patchedBody.client.version).toBe(1);
    expect(patchedBody.client.updatedById).toBe(actorB.id);

    const listed = await listRoute(
      jsonRequest(
        `/api/clients?search=${encodeURIComponent(tag)}&view=hot&page=1&pageSize=1`,
        { cookie: cookieB },
      ),
    );
    expect(listed.status).toBe(200);
    const listBody = await listed.json();
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0].id).toBe(firstClient.id);
    expect(listBody.items[0].owner).toBeDefined();
    expect(JSON.stringify(listBody)).not.toContain("passwordHash");

    const badPageSize = await listRoute(
      jsonRequest("/api/clients?pageSize=500", { cookie: cookieA }),
    );
    expect(badPageSize.status).toBe(400);
    expect((await badPageSize.json()).code).toBe("INVALID_INPUT");

    const contactCreated = await contactCreateRoute(
      jsonRequest(`/api/clients/${firstClient.id}/contacts`, {
        method: "POST",
        cookie: cookieA,
        body: { name: "Second API Contact", email: "second@example.test" },
      }),
      apiContext({ id: firstClient.id }),
    );
    expect(contactCreated.status).toBe(201);
    const contactBody = await contactCreated.json();
    expect(contactBody.contact.isPrimary).toBe(false);

    const contactPatched = await contactPatchRoute(
      jsonRequest(`/api/clients/${firstClient.id}/contacts/${contactBody.contact.id}`, {
        method: "PATCH",
        cookie: cookieB,
        body: { expectedVersion: 0, phone: "+91 98888 77777" },
      }),
      apiContext({ id: firstClient.id, contactId: contactBody.contact.id }),
    );
    expect(contactPatched.status).toBe(200);
    expect((await contactPatched.json()).contact.phone).toBe("+91 98888 77777");

    const contactDeleted = await contactDeleteRoute(
      jsonRequest(`/api/clients/${firstClient.id}/contacts/${contactBody.contact.id}`, {
        method: "DELETE",
        cookie: cookieB,
        body: { expectedVersion: 1 },
      }),
      apiContext({ id: firstClient.id, contactId: contactBody.contact.id }),
    );
    expect(contactDeleted.status).toBe(200);
    expect((await contactDeleted.json()).ok).toBe(true);

    const stalePatch = await patchRoute(
      jsonRequest(`/api/clients/${firstClient.id}`, {
        method: "PATCH",
        cookie: cookieA,
        body: { expectedVersion: 0, priority: "COLD" },
      }),
      apiContext({ id: firstClient.id }),
    );
    expect(stalePatch.status).toBe(409);
    expect((await stalePatch.json()).code).toBe("STALE_VERSION");

    await prisma.client.update({
      where: { id: firstClient.id },
      data: { deletedAt: new Date(), deletedById: actorA.id },
    });
    const deletedDetail = await detailRoute(
      jsonRequest(`/api/clients/${firstClient.id}`, { cookie: cookieA }),
      apiContext({ id: firstClient.id }),
    );
    expect(deletedDetail.status).toBe(404);
    expect((await deletedDetail.json()).code).toBe("NOT_FOUND");
  });
});

// Keep these imports/functions exercised in diagnostic messages if a test fails unexpectedly.
void ensureServiceCatalog;
void ClientServiceError;
