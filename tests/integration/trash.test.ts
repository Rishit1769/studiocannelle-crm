import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import { ClientServiceError, type ClientsDb } from "@/server/services/clients";
import { publishCallNote } from "@/server/services/calls";
import { PermissionError } from "@/server/permissions";
import { PASSWORD_MAX_LENGTH } from "@/server/auth/constants";
import { publishCallNoteSchema } from "@/lib/validation/calls";
import {
  TrashServiceError,
  listTrash,
  permanentlyDeleteRecord,
  restoreRecord,
  softDeleteRecord,
} from "@/server/services/trash";
import {
  EXPIRED_RESTORE_WARNING,
  PERMANENT_DELETE_RATE_LIMIT_SCOPE,
  permanentDeleteConfirmationFor,
} from "@/lib/validation/trash";
import { hashPassword } from "@/server/auth/password";
import { hashRateLimitKey } from "@/server/auth/rate-limit";
import { issueSession } from "@/server/auth/session";
import { sessionCookieName, shouldUseSecureCookie } from "@/server/auth/config";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import { GET as listTrashRoute } from "@/app/api/trash/route";
import { POST as softDeleteRoute } from "@/app/api/trash/soft-delete/route";
import { POST as restoreRoute } from "@/app/api/trash/restore/route";
import { POST as permanentDeleteRoute } from "@/app/api/trash/permanent-delete/route";
import { deleteDeliveryRows } from "./helpers/delivery-cleanup";

vi.mock("@/server/db", () => ({
  getPrismaClient: async () =>
    (globalThis as { __trashTestPrisma?: unknown }).__trashTestPrisma,
  resolveRuntimeDatabaseUrl: async () => "",
  createPrismaClient: () => {
    throw new Error("Runtime Prisma client is not used in integration tests.");
  },
}));

const TEST_SECRET = "test-only-trash-secret-0123456789abcdef0123456789abcdef";
const TEST_PASSWORD = "Synthetic-Trash-Pass-123!";
const FIXED_NOW = new Date("2026-12-27T10:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

let databaseUrl: string;
let prisma: NodePrismaClient;
const createdUserIds = new Set<string>();
const createdClientIds = new Set<string>();
const createdServiceIds = new Set<string>();
const usedRateLimitUserIds = new Set<string>();

function db(): ClientsDb {
  return prisma;
}

async function makeUser(
  label: string,
  options: { passwordHash?: string; state?: "ACTIVE" | "PENDING" | "INACTIVE" } = {},
) {
  const user = await prisma.user.create({
    data: {
      email: `it-trash-${label}-${randomUUID()}@example.test`,
      name: "Synthetic Trash Admin",
      role: "ADMIN",
      state: options.state ?? "ACTIVE",
      timezone: "Asia/Kolkata",
      passwordHash: options.passwordHash ?? null,
    },
  });
  createdUserIds.add(user.id);
  return user;
}

async function makeClient(actorId: string, label: string) {
  const brandName = `Trash Brand ${label} ${randomUUID()}`;
  const client = await prisma.client.create({
    data: {
      clientCode: `IT-${randomUUID().slice(0, 8)}`,
      brandName,
      normalizedBrandName: brandName.toLowerCase(),
      ownerId: actorId,
      stage: "NEW",
      priority: "WARM",
      currency: "INR",
      nextAction: "Follow up with lead",
      nextActionAt: new Date("2027-01-05T10:00:00.000Z"),
      createdById: actorId,
      updatedById: actorId,
    },
  });
  createdClientIds.add(client.id);
  return client;
}

async function makeContact(
  actorId: string,
  clientId: string,
  name: string,
  options: { primary?: boolean } = {},
) {
  const contact = await prisma.contact.create({
    data: {
      clientId,
      name,
      email: `${randomUUID()}@example.test`,
    },
  });
  if (options.primary) {
    await prisma.client.update({
      where: { id: clientId },
      data: { primaryContactId: contact.id, updatedById: actorId },
    });
  }
  return contact;
}

async function makeCall(
  actorId: string,
  clientId: string,
  contactId: string,
  calledAt: Date,
) {
  return prisma.callLog.create({
    data: {
      clientId,
      contactId,
      authorId: actorId,
      calledAt,
      outcome: "INTERESTED",
      discussion: "Sensitive call discussion marker-should-not-appear",
      nextAction: "Call back",
      nextActionAt: new Date("2027-01-06T10:00:00.000Z"),
      needsTeamInput: false,
    },
  });
}

async function makeComment(actorId: string, callLogId: string, body = "Sensitive comment body marker") {
  return prisma.comment.create({
    data: { callLogId, authorId: actorId, body },
  });
}

async function makeAttachment(clientId: string, uploadedById: string) {
  return prisma.attachment.create({
    data: {
      storageKey: `private/${randomUUID()}/marker-storage-key`,
      name: "Synthetic brief.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1234,
      clientId,
      uploadedById,
    },
  });
}

async function cleanupAll() {
  const clientIds = [...createdClientIds];
  const userIds = [...createdUserIds];

  let contactIds: string[] = [];
  let callLogIds: string[] = [];
  let commentIds: string[] = [];
  let attachmentIds: string[] = [];
  if (clientIds.length > 0) {
    const contacts = await prisma.contact.findMany({
      where: { clientId: { in: clientIds } },
      select: { id: true },
    });
    contactIds = contacts.map((row) => row.id);
    const calls = await prisma.callLog.findMany({
      where: { clientId: { in: clientIds } },
      select: { id: true },
    });
    callLogIds = calls.map((row) => row.id);
    const comments =
      callLogIds.length > 0
        ? await prisma.comment.findMany({
            where: { callLogId: { in: callLogIds } },
            select: { id: true },
          })
        : [];
    commentIds = comments.map((row) => row.id);
    const attachments = await prisma.attachment.findMany({
      where: { clientId: { in: clientIds } },
      select: { id: true },
    });
    attachmentIds = attachments.map((row) => row.id);
  }

  const entityIds = [
    ...clientIds,
    ...contactIds,
    ...callLogIds,
    ...commentIds,
    ...attachmentIds,
  ];
  const activityClauses: Array<Record<string, unknown>> = [];
  if (entityIds.length > 0) activityClauses.push({ entityId: { in: entityIds } });
  if (userIds.length > 0) activityClauses.push({ actorId: { in: userIds } });
  if (activityClauses.length > 0) {
    await prisma.activityLog.deleteMany({ where: { OR: activityClauses } });
  }

  if (commentIds.length > 0 || userIds.length > 0) {
    const mentionClauses: Array<Record<string, unknown>> = [];
    if (commentIds.length > 0) mentionClauses.push({ commentId: { in: commentIds } });
    if (userIds.length > 0) mentionClauses.push({ userId: { in: userIds } });
    await prisma.mention.deleteMany({ where: { OR: mentionClauses } });
  }
  if (callLogIds.length > 0) {
    await prisma.noteRead.deleteMany({ where: { callLogId: { in: callLogIds } } });
    await prisma.comment.deleteMany({ where: { callLogId: { in: callLogIds } } });
  } else if (commentIds.length > 0) {
    await prisma.comment.deleteMany({ where: { id: { in: commentIds } } });
  }
  if (clientIds.length > 0) {
    await prisma.callDraft.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.callLog.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.stageHistory.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.clientService.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.attachment.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.client.updateMany({
      where: { id: { in: clientIds } },
      data: { primaryContactId: null },
    });
    await prisma.contact.deleteMany({ where: { clientId: { in: clientIds } } });
    await deleteDeliveryRows(prisma, clientIds);
    await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
  }
  if (userIds.length > 0) {
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  }
  if (createdServiceIds.size > 0) {
    await prisma.service.deleteMany({ where: { id: { in: [...createdServiceIds] } } });
  }
  const limitKeys: string[] = [];
  for (const userId of new Set([...userIds, ...usedRateLimitUserIds])) {
    limitKeys.push(await hashRateLimitKey(PERMANENT_DELETE_RATE_LIMIT_SCOPE, userId));
  }
  if (limitKeys.length > 0) {
    await prisma.authRateLimit.deleteMany({ where: { key: { in: limitKeys } } });
  }
  if (userIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  createdClientIds.clear();
  createdUserIds.clear();
  createdServiceIds.clear();
  usedRateLimitUserIds.clear();
}

beforeAll(() => {
  process.env.AUTH_SECRET = TEST_SECRET;
  databaseUrl = getTestDatabaseUrl();
  runTestMigrations(databaseUrl);
  prisma = createNodePrismaClient(databaseUrl);
  (globalThis as { __trashTestPrisma?: unknown }).__trashTestPrisma = prisma;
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

async function purgeInput(
  actorId: string,
  entityType: "Client" | "Contact" | "CallLog" | "Comment" | "Attachment",
  entityId: string,
  expectedVersion: number,
  password = TEST_PASSWORD,
) {
  return {
    entityType,
    entityId,
    expectedVersion,
    confirmation: permanentDeleteConfirmationFor(entityType, entityId),
    password,
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function publishInput(
  clientId: string,
  contactId: string,
  expectedClientVersion: number,
  calledAt: Date,
) {
  return publishCallNoteSchema.parse({
    clientId,
    contactId,
    expectedClientVersion,
    calledAt: calledAt.toISOString(),
    outcome: "INTERESTED",
    discussion: "Concurrency marker discussion",
    needs: "Concurrency marker needs",
    objections: "Concurrency marker objections",
    nextAction: "Concurrency follow-up",
    nextActionAt: new Date(calledAt.getTime() + 3_600_000).toISOString(),
  });
}

describe("trash provenance, parent tombstones and restore", () => {
  it("masks descendants by parent, preserves independent deletions and restores only non-deleted children", async () => {
    const actor = await makeUser("provenance");
    const client = await makeClient(actor.id, "Provenance");
    const primary = await makeContact(actor.id, client.id, "Primary Contact", { primary: true });
    const secondary = await makeContact(actor.id, client.id, "Secondary Contact");
    const call = await makeCall(actor.id, client.id, primary.id, FIXED_NOW);
    const comment = await makeComment(actor.id, call.id);
    const attachment = await makeAttachment(client.id, actor.id);

    // Independently delete a child first, then delete the call and the parent client.
    const secondaryDeleted = await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Contact", entityId: secondary.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    expect(secondaryDeleted.ok).toBe(true);
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "CallLog", entityId: call.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );

    const list = await listTrash(
      db(),
      { userId: actor.id },
      { page: 1, pageSize: 100 },
      { now: FIXED_NOW },
    );
    const keys = list.items.map((item) => `${item.entityType}:${item.id}`);
    expect(keys).toContain(`Client:${client.id}`);
    expect(keys).toContain(`Contact:${secondary.id}`);
    expect(keys).toContain(`CallLog:${call.id}`);
    // Hidden only by parent tombstone: not independently deleted -> excluded from Trash.
    expect(keys).not.toContain(`Contact:${primary.id}`);
    expect(keys).not.toContain(`Comment:${comment.id}`);
    expect(keys).not.toContain(`Attachment:${attachment.id}`);
    expect(list.items.every((item) => item.label.length > 0)).toBe(true);

    // Restore parent client: only children without independent deletion become visible again.
    const restoredClient = await restoreRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 1 },
      { now: FIXED_NOW },
    );
    expect(restoredClient.ok).toBe(true);
    const afterClientRestore = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(afterClientRestore.deletedAt).toBeNull();
    expect(afterClientRestore.nextAction).toBe("Follow up with lead");
    expect(afterClientRestore.primaryContactId).toBe(primary.id);
    expect(afterClientRestore.clientCode).toBe(client.clientCode);

    const primaryAfter = await prisma.contact.findUniqueOrThrow({ where: { id: primary.id } });
    expect(primaryAfter.deletedAt).toBeNull();
    const secondaryAfter = await prisma.contact.findUniqueOrThrow({
      where: { id: secondary.id },
    });
    expect(secondaryAfter.deletedAt).not.toBeNull();
    const callAfter = await prisma.callLog.findUniqueOrThrow({ where: { id: call.id } });
    expect(callAfter.deletedAt).not.toBeNull();
    const commentAfter = await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } });
    expect(commentAfter.deletedAt).toBeNull();
    const attachmentAfter = await prisma.attachment.findUniqueOrThrow({
      where: { id: attachment.id },
    });
    expect(attachmentAfter.deletedAt).toBeNull();

    // Child restore requires visible parent.
    const parentHiddenList = await listTrash(
      db(),
      { userId: actor.id },
      { page: 1, pageSize: 100 },
      { now: FIXED_NOW },
    );
    const hiddenSecondary = parentHiddenList.items.find(
      (item) => item.entityType === "Contact" && item.id === secondary.id,
    );
    expect(hiddenSecondary?.parentDeleted).toBe(false);
    expect(hiddenSecondary?.restorable).toBe(true);

    // Delete the parent again while call/contact are independently deleted; child restore is blocked.
    const clientFresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: clientFresh.version },
      { now: FIXED_NOW },
    );
    const listWhileParentDeleted = await listTrash(
      db(),
      { userId: actor.id },
      { page: 1, pageSize: 100, type: "Contact" },
      { now: FIXED_NOW },
    );
    const blockedSecondary = listWhileParentDeleted.items.find((item) => item.id === secondary.id);
    expect(blockedSecondary?.parentDeleted).toBe(true);
    expect(blockedSecondary?.restorable).toBe(false);
    expect(blockedSecondary?.restoreBlockedReason).toBe("PARENT_DELETED");
    await expect(
      restoreRecord(
        db(),
        { userId: actor.id },
        {
          entityType: "Contact",
          entityId: secondary.id,
          expectedVersion: secondaryAfter.version,
        },
        { now: FIXED_NOW },
      ),
    ).rejects.toMatchObject({ status: 409, code: "PARENT_DELETED" });

    const restoredAgain = await restoreRecord(
      db(),
      { userId: actor.id },
      {
        entityType: "Client",
        entityId: client.id,
        expectedVersion: clientFresh.version + 1,
      },
      { now: FIXED_NOW },
    );
    expect(restoredAgain.ok).toBe(true);
    await restoreRecord(
      db(),
      { userId: actor.id },
      {
        entityType: "Contact",
        entityId: secondary.id,
        expectedVersion: secondaryAfter.version,
      },
      { now: FIXED_NOW },
    );
    const secondaryVisible = await prisma.contact.findUniqueOrThrow({
      where: { id: secondary.id },
    });
    expect(secondaryVisible.deletedAt).toBeNull();
  });

  it("restores a call log only when client and contact are visible and recalcs lastContactedAt", async () => {
    const actor = await makeUser("call-restore");
    const client = await makeClient(actor.id, "Call Restore");
    const contact = await makeContact(actor.id, client.id, "Contact", { primary: true });
    const call = await makeCall(actor.id, client.id, contact.id, FIXED_NOW);
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "CallLog", entityId: call.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const clientAfterDelete = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(clientAfterDelete.lastContactedAt).toBeNull();

    // Independently delete the contact; then restore the call should be blocked.
    const contactFresh = await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } });
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Contact", entityId: contact.id, expectedVersion: contactFresh.version },
      { now: FIXED_NOW },
    );
    const callFresh = await prisma.callLog.findUniqueOrThrow({ where: { id: call.id } });
    await expect(
      restoreRecord(
        db(),
        { userId: actor.id },
        { entityType: "CallLog", entityId: call.id, expectedVersion: callFresh.version },
        { now: FIXED_NOW },
      ),
    ).rejects.toMatchObject({ status: 409, code: "PARENT_DELETED" });

    const contactDeleted = await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } });
    await restoreRecord(
      db(),
      { userId: actor.id },
      { entityType: "Contact", entityId: contact.id, expectedVersion: contactDeleted.version },
      { now: FIXED_NOW },
    );
    await restoreRecord(
      db(),
      { userId: actor.id },
      { entityType: "CallLog", entityId: call.id, expectedVersion: callFresh.version },
      { now: FIXED_NOW },
    );
    const clientAfterRestore = await prisma.client.findUniqueOrThrow({
      where: { id: client.id },
    });
    expect(clientAfterRestore.lastContactedAt?.toISOString()).toBe(FIXED_NOW.toISOString());
  });
});

describe("soft delete invariants, stale versions and lead preservation", () => {
  it("enforces CAS, reselects primary contacts, recalculates lastContactedAt and preserves lead fields", async () => {
    const actor = await makeUser("invariants");
    const client = await makeClient(actor.id, "Invariants");
    const primary = await makeContact(actor.id, client.id, "Primary", { primary: true });
    const secondary = await makeContact(actor.id, client.id, "Secondary");
    const oldCall = await makeCall(actor.id, client.id, primary.id, new Date("2026-11-01T10:00:00Z"));
    const latestCall = await makeCall(
      actor.id,
      client.id,
      primary.id,
      new Date("2026-12-01T10:00:00Z"),
    );
    await prisma.client.update({
      where: { id: client.id },
      data: { lastContactedAt: latestCall.calledAt },
    });
    const beforeSequence = await prisma.clientCodeSequence.findUnique({ where: { id: "client" } });

    const clientBefore = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });

    // Stale version rejected without mutating or auditing.
    await expect(
      softDeleteRecord(
        db(),
        { userId: actor.id },
        { entityType: "Contact", entityId: secondary.id, expectedVersion: 9 },
        { now: FIXED_NOW },
      ),
    ).rejects.toMatchObject({ status: 409, code: "STALE_VERSION", details: { currentVersion: 0 } });
    const secondaryStale = await prisma.contact.findUniqueOrThrow({ where: { id: secondary.id } });
    expect(secondaryStale.deletedAt).toBeNull();

    // Deleting primary reselects the remaining active contact and bumps client version.
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Contact", entityId: primary.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const clientAfterPrimaryDelete = await prisma.client.findUniqueOrThrow({
      where: { id: client.id },
    });
    expect(clientAfterPrimaryDelete.primaryContactId).toBe(secondary.id);
    expect(clientAfterPrimaryDelete.version).toBe(clientBefore.version + 1);

    // Delete latest call -> lastContactedAt falls back to the older non-deleted call.
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "CallLog", entityId: latestCall.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const clientAfterCallDelete = await prisma.client.findUniqueOrThrow({
      where: { id: client.id },
    });
    expect(clientAfterCallDelete.lastContactedAt?.toISOString()).toBe(
      oldCall.calledAt.toISOString(),
    );
    expect(clientAfterCallDelete.version).toBeGreaterThan(clientAfterPrimaryDelete.version);

    // Restoring a call log requires its contact visible; restore the primary contact first.
    const primaryDeleted = await prisma.contact.findUniqueOrThrow({ where: { id: primary.id } });
    await restoreRecord(
      db(),
      { userId: actor.id },
      { entityType: "Contact", entityId: primary.id, expectedVersion: primaryDeleted.version },
      { now: FIXED_NOW },
    );

    // Restore latest call -> lastContactedAt returns to the newest non-deleted call.
    const latestFresh = await prisma.callLog.findUniqueOrThrow({ where: { id: latestCall.id } });
    await restoreRecord(
      db(),
      { userId: actor.id },
      { entityType: "CallLog", entityId: latestCall.id, expectedVersion: latestFresh.version },
      { now: FIXED_NOW },
    );
    const clientAfterCallRestore = await prisma.client.findUniqueOrThrow({
      where: { id: client.id },
    });
    expect(clientAfterCallRestore.lastContactedAt?.toISOString()).toBe(
      latestCall.calledAt.toISOString(),
    );

    // Soft delete and restore the client itself: nextAction, code and sequence are preserved.
    const clientForDelete = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: clientForDelete.version },
      { now: FIXED_NOW },
    );
    const deletedClient = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(deletedClient.deletedAt).not.toBeNull();
    expect(deletedClient.nextAction).toBe("Follow up with lead");
    expect(deletedClient.clientCode).toBe(client.clientCode);

    await restoreRecord(
      db(),
      { userId: actor.id },
      {
        entityType: "Client",
        entityId: client.id,
        expectedVersion: clientForDelete.version + 1,
      },
      { now: FIXED_NOW },
    );
    const restoredClient = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(restoredClient.nextAction).toBe("Follow up with lead");
    expect(restoredClient.clientCode).toBe(client.clientCode);
    const afterSequence = await prisma.clientCodeSequence.findUnique({ where: { id: "client" } });
    expect(afterSequence?.lastValue ?? 0).toBe(beforeSequence?.lastValue ?? 0);

    // Delete every remaining active contact -> primary cleared; restoring reselects it.
    const primaryFresh = await prisma.contact.findUniqueOrThrow({ where: { id: primary.id } });
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Contact", entityId: primary.id, expectedVersion: primaryFresh.version },
      { now: FIXED_NOW },
    );
    const secondaryFresh = await prisma.contact.findUniqueOrThrow({ where: { id: secondary.id } });
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      {
        entityType: "Contact",
        entityId: secondary.id,
        expectedVersion: secondaryFresh.version,
      },
      { now: FIXED_NOW },
    );
    const clientNoPrimary = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(clientNoPrimary.primaryContactId).toBeNull();
    const secondaryDeleted = await prisma.contact.findUniqueOrThrow({
      where: { id: secondary.id },
    });
    await restoreRecord(
      db(),
      { userId: actor.id },
      {
        entityType: "Contact",
        entityId: secondary.id,
        expectedVersion: secondaryDeleted.version,
      },
      { now: FIXED_NOW },
    );
    const clientRestoredPrimary = await prisma.client.findUniqueOrThrow({
      where: { id: client.id },
    });
    expect(clientRestoredPrimary.primaryContactId).toBe(secondary.id);

    const audits = await prisma.activityLog.findMany({
      where: {
        OR: [
          { entityType: "Client", entityId: client.id },
          { entityType: "Contact", entityId: primary.id },
          { entityType: "CallLog", entityId: latestCall.id },
        ],
      },
    });
    const actions = audits.map((row) => row.action);
    expect(actions).toContain("client.primary_contact_changed");
    expect(actions).toContain("client.last_contacted_changed");
    expect(actions).toContain("contact.deleted");
    expect(actions).toContain("client.deleted");
    expect(actions).toContain("client.restored");
  });
});

describe("retention expiry and stale restore", () => {
  it("rejects expired and stale restores and marks expired records in the list", async () => {
    const actor = await makeUser("expiry");
    const client = await makeClient(actor.id, "Expiry");
    const deletedAt = new Date("2026-12-01T10:00:00.000Z");

    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: deletedAt },
    );
    const afterWindow = new Date(deletedAt.getTime() + 31 * DAY_MS);

    // Stale version inside the window still fails stale first.
    await expect(
      restoreRecord(
        db(),
        { userId: actor.id },
        { entityType: "Client", entityId: client.id, expectedVersion: 99 },
        { now: new Date(deletedAt.getTime() + DAY_MS) },
      ),
    ).rejects.toMatchObject({ status: 409, code: "STALE_VERSION" });

    await expect(
      restoreRecord(
        db(),
        { userId: actor.id },
        { entityType: "Client", entityId: client.id, expectedVersion: 1 },
        { now: afterWindow },
      ),
    ).rejects.toMatchObject({ status: 410, code: "RESTORE_EXPIRED" });

    const list = await listTrash(
      db(),
      { userId: actor.id },
      { page: 1, pageSize: 100 },
      { now: afterWindow },
    );
    const item = list.items.find((entry) => entry.entityType === "Client" && entry.id === client.id);
    expect(item?.expired).toBe(true);
    expect(item?.withinRetentionWindow).toBe(false);
    expect(item?.restorable).toBe(false);
    expect(item?.restoreBlockedReason).toBe("EXPIRED");
    expect(item?.restoreWarning).toBe(EXPIRED_RESTORE_WARNING);
    expect(item?.restorableUntil).toBe(
      new Date(deletedAt.getTime() + 30 * DAY_MS).toISOString(),
    );

    // Boundary is inclusive.
    await expect(
      restoreRecord(
        db(),
        { userId: actor.id },
        { entityType: "Client", entityId: client.id, expectedVersion: 1 },
        { now: new Date(deletedAt.getTime() + 30 * DAY_MS) },
      ),
    ).resolves.toMatchObject({ ok: true });
  });
});

describe("permanent deletion, dependency guards, password proof and audit", () => {
  it("purges a deleted client cascade in FK-safe order with minimal audit and stable code sequence", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("purge-client", { passwordHash });
    const client = await makeClient(actor.id, "Purge Client");
    const contact = await makeContact(actor.id, client.id, "Purge Contact", { primary: true });
    const call = await makeCall(actor.id, client.id, contact.id, FIXED_NOW);
    const comment = await makeComment(actor.id, call.id, "Sensitive purge comment content");
    await prisma.mention.create({ data: { commentId: comment.id, userId: actor.id } });
    await prisma.noteRead.create({ data: { callLogId: call.id, userId: actor.id } });
    await prisma.callDraft.create({
      data: { authorId: actor.id, clientId: client.id, payload: { note: "marker-draft" } },
    });
    await prisma.stageHistory.create({
      data: {
        clientId: client.id,
        fromStage: "NEW",
        toStage: "CONTACTED",
        changedById: actor.id,
        reason: "marker-stage-reason",
      },
    });
    const service = await prisma.service.create({
      data: {
        key: `it_${randomUUID().slice(0, 12)}`,
        name: "Synthetic Service",
        active: true,
        position: 99,
      },
    });
    createdServiceIds.add(service.id);
    await prisma.clientService.create({ data: { clientId: client.id, serviceId: service.id } });
    const sequenceBefore = await prisma.clientCodeSequence.findUnique({ where: { id: "client" } });

    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const deletedClient = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });

    // Confirmation must exactly match entityType:id.
    await expect(
      permanentlyDeleteRecord(
        db(),
        { userId: actor.id },
        {
          entityType: "Client",
          entityId: client.id,
          expectedVersion: deletedClient.version,
          confirmation: `Client:${contact.id}`,
          password: TEST_PASSWORD,
        },
        { now: FIXED_NOW },
      ),
    ).rejects.toMatchObject({ status: 400, code: "CONFIRMATION_MISMATCH" });

    // Wrong password rejected.
    await expect(
      permanentlyDeleteRecord(
        db(),
        { userId: actor.id },
        {
          ...(await purgeInput(actor.id, "Client", client.id, deletedClient.version)),
          password: "Wrong-Synthetic-Pass-999!",
        },
        { now: FIXED_NOW },
      ),
    ).rejects.toMatchObject({ status: 403, code: "INVALID_PASSWORD" });
    expect(await prisma.client.count({ where: { id: client.id } })).toBe(1);

    // Non-deleted records cannot be permanently deleted.
    const activeClient = await makeClient(actor.id, "Active Client");
    const activeDeletedCheck = await permanentlyDeleteRecord(
      db(),
      { userId: actor.id },
      await purgeInput(actor.id, "Client", activeClient.id, 0),
      { now: FIXED_NOW },
    ).catch((error: unknown) => error);
    expect(activeDeletedCheck).toBeInstanceOf(TrashServiceError);
    expect((activeDeletedCheck as TrashServiceError).code).toBe("NOT_DELETED");

    const purged = await permanentlyDeleteRecord(
      db(),
      { userId: actor.id },
      await purgeInput(actor.id, "Client", client.id, deletedClient.version),
      { now: FIXED_NOW },
    );
    expect(purged.ok).toBe(true);
    expect(purged.counts).toMatchObject({
      contacts: 1,
      callLogs: 1,
      comments: 1,
      noteReads: 1,
      mentions: 1,
      callDrafts: 1,
      stageHistory: 1,
      clientServices: 1,
      attachments: 0,
    });

    expect(await prisma.client.count({ where: { id: client.id } })).toBe(0);
    expect(await prisma.contact.count({ where: { clientId: client.id } })).toBe(0);
    expect(await prisma.callLog.count({ where: { clientId: client.id } })).toBe(0);
    expect(await prisma.comment.count({ where: { callLogId: call.id } })).toBe(0);
    expect(await prisma.noteRead.count({ where: { callLogId: call.id } })).toBe(0);
    expect(await prisma.mention.count({ where: { commentId: comment.id } })).toBe(0);
    expect(await prisma.callDraft.count({ where: { clientId: client.id } })).toBe(0);
    expect(await prisma.stageHistory.count({ where: { clientId: client.id } })).toBe(0);
    expect(await prisma.clientService.count({ where: { clientId: client.id } })).toBe(0);

    const sequenceAfter = await prisma.clientCodeSequence.findUnique({ where: { id: "client" } });
    expect(sequenceAfter?.lastValue ?? 0).toBe(sequenceBefore?.lastValue ?? 0);

    const audit = await prisma.activityLog.findFirstOrThrow({
      where: { entityType: "Client", entityId: client.id, action: "trash.permanently_deleted" },
    });
    const auditJson = JSON.stringify(audit);
    expect(audit.actorId).toBe(actor.id);
    expect(audit.metadata).toMatchObject({
      entityType: "Client",
      counts: expect.objectContaining({ contacts: 1, callLogs: 1, comments: 1 }),
    });
    expect(auditJson).not.toContain("Purge Client");
    expect(auditJson).not.toContain("Purge Contact");
    expect(auditJson).not.toContain("Sensitive purge comment content");
    expect(auditJson).not.toContain(TEST_PASSWORD);
    expect(auditJson).not.toContain("marker-draft");
  });

  it("blocks client/attachment purges with attachment records and blocks contacts with dependent calls", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("guards", { passwordHash });

    const clientWithAttachment = await makeClient(actor.id, "Attachment Client");
    const attachment = await makeAttachment(clientWithAttachment.id, actor.id);
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Attachment", entityId: attachment.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const attachmentFresh = await prisma.attachment.findUniqueOrThrow({
      where: { id: attachment.id },
    });
    const attachmentReject = await permanentlyDeleteRecord(
      db(),
      { userId: actor.id },
      await purgeInput(actor.id, "Attachment", attachment.id, attachmentFresh.version),
      { now: FIXED_NOW },
    ).catch((error: unknown) => error);
    expect(attachmentReject).toBeInstanceOf(TrashServiceError);
    expect((attachmentReject as TrashServiceError).status).toBe(503);
    expect((attachmentReject as TrashServiceError).code).toBe("STORAGE_UNAVAILABLE");
    expect(await prisma.attachment.count({ where: { id: attachment.id } })).toBe(1);

    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: clientWithAttachment.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const clientFresh = await prisma.client.findUniqueOrThrow({
      where: { id: clientWithAttachment.id },
    });
    const clientReject = await permanentlyDeleteRecord(
      db(),
      { userId: actor.id },
      await purgeInput(actor.id, "Client", clientWithAttachment.id, clientFresh.version),
      { now: FIXED_NOW },
    ).catch((error: unknown) => error);
    expect(clientReject).toBeInstanceOf(TrashServiceError);
    expect((clientReject as TrashServiceError).code).toBe("CLIENT_HAS_ATTACHMENTS");
    expect(await prisma.client.count({ where: { id: clientWithAttachment.id } })).toBe(1);
    expect(await prisma.attachment.count({ where: { clientId: clientWithAttachment.id } })).toBe(
      1,
    );

    const clientWithCall = await makeClient(actor.id, "Call Dependency Client");
    const contact = await makeContact(actor.id, clientWithCall.id, "Dependent Contact", {
      primary: true,
    });
    await makeCall(actor.id, clientWithCall.id, contact.id, FIXED_NOW);
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Contact", entityId: contact.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const contactFresh = await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } });
    const contactReject = await permanentlyDeleteRecord(
      db(),
      { userId: actor.id },
      await purgeInput(actor.id, "Contact", contact.id, contactFresh.version),
      { now: FIXED_NOW },
    ).catch((error: unknown) => error);
    expect(contactReject).toBeInstanceOf(TrashServiceError);
    expect((contactReject as TrashServiceError).code).toBe("DEPENDENT_CALL_LOGS");
    expect(await prisma.contact.count({ where: { id: contact.id } })).toBe(1);

    const list = await listTrash(
      db(),
      { userId: actor.id },
      { page: 1, pageSize: 100 },
      { now: FIXED_NOW },
    );
    const attachmentItem = list.items.find(
      (item) => item.entityType === "Attachment" && item.id === attachment.id,
    );
    expect(attachmentItem?.permanentDeletion.eligible).toBe(true);
    expect(attachmentItem?.permanentDeletion.blockedReason).toBeNull();
    const clientItem = list.items.find(
      (item) => item.entityType === "Client" && item.id === clientWithAttachment.id,
    );
    expect(clientItem?.permanentDeletion.blockedReason).toBe("CLIENT_HAS_ATTACHMENTS");
    const contactItem = list.items.find(
      (item) => item.entityType === "Contact" && item.id === contact.id,
    );
    expect(contactItem?.permanentDeletion.blockedReason).toBe("DEPENDENT_CALL_LOGS");
  });

  it("safely cascades comments/reads/mentions for deleted call logs and comments", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("cascade-children", { passwordHash });
    const client = await makeClient(actor.id, "Child Cascade");
    const contact = await makeContact(actor.id, client.id, "Contact", { primary: true });
    const call = await makeCall(actor.id, client.id, contact.id, FIXED_NOW);
    const comment = await makeComment(actor.id, call.id);
    await prisma.mention.create({ data: { commentId: comment.id, userId: actor.id } });
    await prisma.noteRead.create({ data: { callLogId: call.id, userId: actor.id } });

    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "CallLog", entityId: call.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const callFresh = await prisma.callLog.findUniqueOrThrow({ where: { id: call.id } });
    const purged = await permanentlyDeleteRecord(
      db(),
      { userId: actor.id },
      await purgeInput(actor.id, "CallLog", call.id, callFresh.version),
      { now: FIXED_NOW },
    );
    expect(purged.counts).toMatchObject({ callLogs: 1, comments: 1, noteReads: 1, mentions: 1 });
    expect(await prisma.callLog.count({ where: { id: call.id } })).toBe(0);
    expect(await prisma.comment.count({ where: { callLogId: call.id } })).toBe(0);
    expect(await prisma.noteRead.count({ where: { callLogId: call.id } })).toBe(0);
    expect(await prisma.mention.count({ where: { commentId: comment.id } })).toBe(0);

    const secondCall = await makeCall(actor.id, client.id, contact.id, new Date("2026-12-26T10:00:00Z"));
    const secondComment = await makeComment(actor.id, secondCall.id);
    await prisma.mention.create({ data: { commentId: secondComment.id, userId: actor.id } });
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Comment", entityId: secondComment.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const commentFresh = await prisma.comment.findUniqueOrThrow({
      where: { id: secondComment.id },
    });
    const purgedComment = await permanentlyDeleteRecord(
      db(),
      { userId: actor.id },
      await purgeInput(actor.id, "Comment", secondComment.id, commentFresh.version),
      { now: FIXED_NOW },
    );
    expect(purgedComment.counts).toMatchObject({ comments: 1, mentions: 1 });
    expect(await prisma.comment.count({ where: { id: secondComment.id } })).toBe(0);
    expect(await prisma.mention.count({ where: { commentId: secondComment.id } })).toBe(0);
    expect(await prisma.callLog.count({ where: { id: secondCall.id } })).toBe(1);
  });

  it("rate limits permanent-delete password attempts using hashed keys", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("rate-limit", { passwordHash });
    usedRateLimitUserIds.add(actor.id);
    const client = await makeClient(actor.id, "Rate Limit");
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const fresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        permanentlyDeleteRecord(
          db(),
          { userId: actor.id },
          {
            ...(await purgeInput(actor.id, "Client", client.id, fresh.version)),
            password: "Wrong-Synthetic-Pass-999!",
          },
          { now: FIXED_NOW },
        ),
      ).rejects.toMatchObject({ status: 403, code: "INVALID_PASSWORD" });
    }
    await expect(
      permanentlyDeleteRecord(
        db(),
        { userId: actor.id },
        await purgeInput(actor.id, "Client", client.id, fresh.version),
        { now: FIXED_NOW },
      ),
    ).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });
    expect(await prisma.client.count({ where: { id: client.id } })).toBe(1);

    const key = await hashRateLimitKey(PERMANENT_DELETE_RATE_LIMIT_SCOPE, actor.id);
    const bucket = await prisma.authRateLimit.findUnique({ where: { key } });
    expect(bucket).not.toBeNull();
    expect(bucket?.key).not.toContain(actor.id);
  });
});

describe("trash concurrency locking and direct-service authorization", () => {
  it("returns the actual post-recalculation client version after a multi-increment restore", async () => {
    const actor = await makeUser("restore-version");
    const client = await makeClient(actor.id, "Restore Version");
    const contact = await makeContact(actor.id, client.id, "Primary", { primary: true });
    const call = await makeCall(actor.id, client.id, contact.id, FIXED_NOW);
    // Simulate stale derived fields that restore must repair, forcing the
    // restore to increment the client version more than once.
    await prisma.client.update({
      where: { id: client.id },
      data: { primaryContactId: null, lastContactedAt: null },
    });

    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const deleted = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });

    const restored = await restoreRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: deleted.version },
      { now: FIXED_NOW },
    );
    const finalClient = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(finalClient.primaryContactId).toBe(contact.id);
    expect(finalClient.lastContactedAt?.toISOString()).toBe(call.calledAt.toISOString());
    expect(finalClient.version).toBeGreaterThan(deleted.version + 1);
    expect(restored.version).toBe(finalClient.version);
  });

  it("locks the parent client before child reads so a concurrent child edit yields a clean stale conflict", async () => {
    const actor = await makeUser("lock-stale");
    const client = await makeClient(actor.id, "Lock Stale");
    const contact = await makeContact(actor.id, client.id, "Primary", { primary: true });

    const acquired = deferred();
    const release = deferred();
    const blocker = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Client WHERE id = ${client.id} FOR UPDATE`;
      acquired.resolve();
      await release.promise;
    });
    await acquired.promise;
    let soft: Promise<unknown> | null = null;
    try {
      soft = softDeleteRecord(
        db(),
        { userId: actor.id },
        { entityType: "Contact", entityId: contact.id, expectedVersion: 0 },
        { now: FIXED_NOW },
      ).then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );

      await new Promise((resolve) => setTimeout(resolve, 150));
      const untouched = await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } });
      expect(untouched.deletedAt).toBeNull();
      expect(untouched.version).toBe(0);

      // Another writer commits a child edit while the trash transaction is
      // waiting on the parent client row lock.
      await prisma.contact.update({
        where: { id: contact.id },
        data: { name: "Concurrent Edit", version: { increment: 1 } },
      });
      release.resolve();
      await blocker;
      const outcome = (await soft) as
        | { ok: true; value: unknown }
        | { ok: false; error: unknown };
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error).toBeInstanceOf(TrashServiceError);
        expect(outcome.error).toMatchObject({
          status: 409,
          code: "STALE_VERSION",
          details: { currentVersion: 1 },
        });
      }
      const after = await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } });
      expect(after.deletedAt).toBeNull();
      expect(after.name).toBe("Concurrent Edit");
      expect(after.version).toBe(1);
    } finally {
      release.resolve();
      await blocker.catch(() => undefined);
    }
  });

  it("serializes concurrent call soft-delete and call publication without stale lastContactedAt", async () => {
    const actor = await makeUser("concurrent-call");
    const client = await makeClient(actor.id, "Concurrent Call");
    const contact = await makeContact(actor.id, client.id, "Primary", { primary: true });
    const existingCall = await makeCall(
      actor.id,
      client.id,
      contact.id,
      new Date("2026-12-01T10:00:00.000Z"),
    );
    await prisma.client.update({
      where: { id: client.id },
      data: { lastContactedAt: existingCall.calledAt },
    });
    const clientBefore = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    const newCalledAt = new Date("2026-12-27T09:30:00.000Z");

    const [deleteOutcome, publishOutcome] = await Promise.allSettled([
      softDeleteRecord(
        db(),
        { userId: actor.id },
        { entityType: "CallLog", entityId: existingCall.id, expectedVersion: 0 },
        { now: FIXED_NOW },
      ),
      publishCallNote(
        prisma,
        { userId: actor.id },
        publishInput(client.id, contact.id, clientBefore.version, newCalledAt),
        { now: FIXED_NOW },
      ),
    ]);

    expect(deleteOutcome.status).toBe("fulfilled");
    if (publishOutcome.status === "rejected") {
      expect(publishOutcome.reason).toMatchObject({ status: 409, code: "STALE_VERSION" });
    } else {
      expect(publishOutcome.status).toBe("fulfilled");
    }

    const finalClient = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    const activeCalls = await prisma.callLog.findMany({
      where: { clientId: client.id, deletedAt: null },
      orderBy: [{ calledAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    });
    const expectedLatest = activeCalls[0]?.calledAt.toISOString() ?? null;
    expect(finalClient.lastContactedAt?.toISOString() ?? null).toBe(expectedLatest);
  });

  it("re-checks active admin credential under a lock before permanent delete and caps password length", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("purge-lock", { passwordHash });
    const client = await makeClient(actor.id, "Purge Lock");
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const fresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });

    // Overlong verifier input is capped by the existing password max length.
    const tooLong = await permanentlyDeleteRecord(
      db(),
      { userId: actor.id },
      {
        ...(await purgeInput(actor.id, "Client", client.id, fresh.version)),
        password: "A".repeat(PASSWORD_MAX_LENGTH + 1),
      },
      { now: FIXED_NOW },
    ).catch((error: unknown) => error);
    expect(tooLong).toBeInstanceOf(TrashServiceError);
    expect((tooLong as TrashServiceError).code).toBe("INVALID_PASSWORD");
    expect(await prisma.client.count({ where: { id: client.id } })).toBe(1);

    const acquired = deferred();
    const release = deferred();
    const blocker = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM Client WHERE id = ${client.id} FOR UPDATE`;
      acquired.resolve();
      await release.promise;
    });
    await acquired.promise;
    try {
      const pending = permanentlyDeleteRecord(
        db(),
        { userId: actor.id },
        await purgeInput(actor.id, "Client", client.id, fresh.version),
        { now: FIXED_NOW },
      ).then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );

      // Let the service finish reading the actor and PBKDF2 verification, then
      // rotate the credential before the transaction can proceed.
      await new Promise((resolve) => setTimeout(resolve, 250));
      const rotatedHash = await hashPassword("Rotated-Synthetic-Pass-456!");
      await prisma.user.update({
        where: { id: actor.id },
        data: { passwordHash: rotatedHash, version: { increment: 1 } },
      });
      release.resolve();
      await blocker;
      const outcome = await pending;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error).toBeInstanceOf(TrashServiceError);
        expect(outcome.error).toMatchObject({ status: 403, code: "INVALID_PASSWORD" });
      }
      expect(await prisma.client.count({ where: { id: client.id } })).toBe(1);
      expect(
        await prisma.activityLog.count({
          where: {
            entityType: "Client",
            entityId: client.id,
            action: "trash.permanently_deleted",
          },
        }),
      ).toBe(0);
    } finally {
      release.resolve();
      await blocker.catch(() => undefined);
    }
  });

  it("rejects direct service calls from inactive admins", async () => {
    const active = await makeUser("direct-active");
    const inactive = await makeUser("direct-inactive", { state: "INACTIVE" });
    const client = await makeClient(active.id, "Direct Auth");

    const softDelete = await softDeleteRecord(
      db(),
      { userId: inactive.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    ).catch((error: unknown) => error);
    expect(softDelete).toBeInstanceOf(PermissionError);
    expect((softDelete as PermissionError).status).toBe(403);

    const list = await listTrash(
      db(),
      { userId: inactive.id },
      { page: 1, pageSize: 10 },
      { now: FIXED_NOW },
    ).catch((error: unknown) => error);
    expect(list).toBeInstanceOf(PermissionError);
    expect((list as PermissionError).status).toBe(403);

    const intact = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(intact.deletedAt).toBeNull();
    expect(intact.version).toBe(0);
  });
});

describe("trash API contract", () => {
  it("guards auth/origin/content-type, paginates/filters safely and confirms permanent deletion", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("api", { passwordHash });
    const inactive = await makeUser("api-inactive", { state: "INACTIVE" });
    const cookie = await cookieFor(actor.id);
    const inactiveCookie = await cookieFor(inactive.id);

    const unauth = await listTrashRoute(jsonRequest("/api/trash"));
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toMatchObject({ code: "UNAUTHENTICATED" });

    const inactiveRes = await listTrashRoute(
      jsonRequest("/api/trash", { cookie: inactiveCookie }),
    );
    expect(inactiveRes.status).toBe(401);

    const crossOrigin = await softDeleteRoute(
      jsonRequest("/api/trash/soft-delete", {
        method: "POST",
        cookie,
        origin: "http://evil.example",
        body: { entityType: "Client", entityId: "x", expectedVersion: 0 },
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const nonJson = await softDeleteRoute(
      jsonRequest("/api/trash/soft-delete", {
        method: "POST",
        cookie,
        contentType: "text/plain",
        body: { entityType: "Client", entityId: "x", expectedVersion: 0 },
      }),
    );
    expect(nonJson.status).toBe(415);

    const invalid = await restoreRoute(
      jsonRequest("/api/trash/restore", {
        method: "POST",
        cookie,
        body: { entityType: "User", entityId: "x", expectedVersion: 0 },
      }),
    );
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).code).toBe("INVALID_INPUT");

    const client = await makeClient(actor.id, "API Client");
    const contact = await makeContact(actor.id, client.id, "API Contact", { primary: true });
    const call = await makeCall(actor.id, client.id, contact.id, FIXED_NOW);
    const comment = await makeComment(actor.id, call.id, "API secret comment marker");
    const attachment = await makeAttachment(client.id, actor.id);
    await prisma.mention.create({ data: { commentId: comment.id, userId: actor.id } });

    const softDeleted = await softDeleteRoute(
      jsonRequest("/api/trash/soft-delete", {
        method: "POST",
        cookie,
        body: { entityType: "Comment", entityId: comment.id, expectedVersion: 0 },
      }),
    );
    expect(softDeleted.status).toBe(200);
    expect(softDeleted.headers.get("cache-control")).toContain("no-store");
    expect((await softDeleted.json()).ok).toBe(true);

    const genericSoft = await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Attachment", entityId: attachment.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    expect(genericSoft.ok).toBe(true);

    const listed = await listTrashRoute(
      jsonRequest("/api/trash?page=1&pageSize=1", { cookie }),
    );
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toContain("no-store");
    const listedBody = await listed.json();
    expect(listedBody.page).toBe(1);
    expect(listedBody.pageSize).toBe(1);
    expect(listedBody.items).toHaveLength(1);
    expect(listedBody.total).toBe(2);
    expect(listedBody.totalPages).toBe(2);
    const listedJson = JSON.stringify(listedBody);
    expect(listedJson).not.toContain("API secret comment marker");
    expect(listedJson).not.toContain("marker-storage-key");
    expect(listedJson).not.toContain("passwordHash");

    const commentFiltered = await listTrashRoute(
      jsonRequest("/api/trash?type=Comment", { cookie }),
    );
    expect(commentFiltered.status).toBe(200);
    const commentBody = await commentFiltered.json();
    expect(commentBody.items).toHaveLength(1);
    expect(commentBody.items[0].entityType).toBe("Comment");

    const commentFresh = await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } });
    const restored = await restoreRoute(
      jsonRequest("/api/trash/restore", {
        method: "POST",
        cookie,
        body: {
          entityType: "Comment",
          entityId: comment.id,
          expectedVersion: commentFresh.version,
        },
      }),
    );
    expect(restored.status).toBe(200);
    expect((await restored.json()).ok).toBe(true);

    // Permanent delete of the now non-deleted comment is rejected.
    const notDeleted = await permanentDeleteRoute(
      jsonRequest("/api/trash/permanent-delete", {
        method: "POST",
        cookie,
        body: {
          ...(await purgeInput(actor.id, "Comment", comment.id, commentFresh.version + 1)),
        },
      }),
    );
    expect(notDeleted.status).toBe(409);
    expect((await notDeleted.json()).code).toBe("NOT_DELETED");

    await softDeleteRoute(
      jsonRequest("/api/trash/soft-delete", {
        method: "POST",
        cookie,
        body: { entityType: "Comment", entityId: comment.id, expectedVersion: commentFresh.version + 1 },
      }),
    );
    const commentDeleted = await prisma.comment.findUniqueOrThrow({ where: { id: comment.id } });

    const wrongPass = await permanentDeleteRoute(
      jsonRequest("/api/trash/permanent-delete", {
        method: "POST",
        cookie,
        body: {
          ...(await purgeInput(actor.id, "Comment", comment.id, commentDeleted.version)),
          password: "Wrong-Synthetic-Pass-999!",
        },
      }),
    );
    expect(wrongPass.status).toBe(403);
    expect((await wrongPass.json()).error).toMatch(/Password verification failed/);

    const permanent = await permanentDeleteRoute(
      jsonRequest("/api/trash/permanent-delete", {
        method: "POST",
        cookie,
        body: await purgeInput(actor.id, "Comment", comment.id, commentDeleted.version),
      }),
    );
    expect(permanent.status).toBe(200);
    const permanentBody = await permanent.json();
    expect(permanentBody.ok).toBe(true);
    expect(permanentBody.counts).toMatchObject({ comments: 1, mentions: 1 });
    expect(await prisma.comment.count({ where: { id: comment.id } })).toBe(0);
    expect(await prisma.mention.count({ where: { commentId: comment.id } })).toBe(0);
    expect(JSON.stringify(permanentBody)).not.toContain(TEST_PASSWORD);

    const softDeleteResponse = await softDeleteRoute(
      jsonRequest("/api/trash/soft-delete", {
        method: "POST",
        cookie,
        body: { entityType: "Contact", entityId: contact.id, expectedVersion: 0 },
      }),
    );
    expect(softDeleteResponse.status).toBe(200);
    expect(await prisma.contact.count({ where: { id: contact.id } })).toBe(1);
    const clientRow = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(clientRow.primaryContactId).toBeNull();

    // Keep the client service error import exercised for diagnostics parity.
    void ClientServiceError;
  });
});
