import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import { hashPassword } from "@/server/auth/password";
import { hashRateLimitKey } from "@/server/auth/rate-limit";
import { issueSession } from "@/server/auth/session";
import { sessionCookieName, shouldUseSecureCookie } from "@/server/auth/config";
import { PermissionError } from "@/server/permissions";
import {
  ATTACHMENT_UPLOAD_RATE_LIMIT_SCOPE,
  AttachmentServiceError,
  downloadAttachment,
  listClientAttachments,
  uploadAttachment,
} from "@/server/services/attachments";
import type { AttachmentStorage } from "@/server/storage/r2";
import {
  TrashServiceError,
  listTrash,
  permanentlyDeleteRecord,
  restoreRecord,
  softDeleteRecord,
} from "@/server/services/trash";
import {
  ATTACHMENT_PERMANENT_DELETE_WARNING,
  PERMANENT_DELETE_RATE_LIMIT_SCOPE,
  PURGE_PENDING_RESTORE_WARNING,
  permanentDeleteConfirmationFor,
} from "@/lib/validation/trash";
import { MAX_ATTACHMENT_BYTES } from "@/components/files/constants";
import { MAX_ATTACHMENT_REQUEST_BYTES } from "@/server/services/attachments/validation";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import {
  GET as listAttachmentsRoute,
  POST as uploadAttachmentsRoute,
} from "@/app/api/attachments/route";
import { GET as downloadRoute } from "@/app/api/attachments/[id]/download/route";
import { POST as recoverRoute } from "@/app/api/attachments/[id]/recover/route";
import { POST as permanentDeleteRoute } from "@/app/api/trash/permanent-delete/route";
import { POST as softDeleteRoute } from "@/app/api/trash/soft-delete/route";
import { POST as restoreRoute } from "@/app/api/trash/restore/route";
import { GET as listTrashRoute } from "@/app/api/trash/route";
import { deleteDeliveryRows } from "./helpers/delivery-cleanup";

type TestGlobals = {
  __attachmentTestPrisma?: unknown;
  __attachmentTestStorage?: unknown;
};

vi.mock("@/server/db", () => ({
  getPrismaClient: async () =>
    (globalThis as TestGlobals).__attachmentTestPrisma,
  resolveRuntimeDatabaseUrl: async () => "",
  createPrismaClient: () => {
    throw new Error("Runtime Prisma client is not used in integration tests.");
  },
}));

vi.mock("@/server/storage", () => ({
  resolveAttachmentStorage: async () => {
    const storage = (globalThis as TestGlobals).__attachmentTestStorage;
    if (!storage) {
      const { StorageUnavailableError } = await import("@/server/storage/r2");
      throw new StorageUnavailableError();
    }
    return storage;
  },
}));

const TEST_SECRET = "test-only-attachments-secret-0123456789abcdef0123456789abcdef";
const TEST_PASSWORD = "Synthetic-Attachments-Pass-123!";
const FIXED_NOW = new Date("2026-12-27T10:00:00.000Z");

class MemoryAttachmentStorage implements AttachmentStorage {
  readonly objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  readonly keysSeen: string[] = [];
  putCalls = 0;
  getCalls = 0;
  deleteCalls = 0;
  failNextPut = false;
  failNextDelete = false;
  failNextGet = false;
  onPut?: (key: string) => Promise<void> | void;

  async put(key: string, bytes: Uint8Array, options: { contentType: string }): Promise<void> {
    this.putCalls += 1;
    this.keysSeen.push(key);
    if (this.failNextPut) {
      this.failNextPut = false;
      throw new Error("simulated R2 put failure");
    }
    this.objects.set(key, { bytes: bytes.slice(), contentType: options.contentType });
    if (this.onPut) {
      const hook = this.onPut;
      this.onPut = undefined;
      await hook(key);
    }
  }

  async get(key: string) {
    this.getCalls += 1;
    if (this.failNextGet) {
      this.failNextGet = false;
      throw new Error("simulated R2 get failure");
    }
    const stored = this.objects.get(key);
    if (!stored) return null;
    return {
      size: stored.bytes.byteLength,
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(stored.bytes);
          controller.close();
        },
      }),
    };
  }

  async delete(key: string): Promise<void> {
    this.deleteCalls += 1;
    this.keysSeen.push(key);
    if (this.failNextDelete) {
      this.failNextDelete = false;
      throw new Error("simulated R2 delete failure");
    }
    this.objects.delete(key);
  }
}

let databaseUrl: string;
let prisma: NodePrismaClient;
let storage: MemoryAttachmentStorage;
const createdUserIds = new Set<string>();
const createdClientIds = new Set<string>();
const usedRateLimitUserIds = new Set<string>();

function db() {
  return prisma;
}

function pdfBytes(label = "synthetic"): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.7\n${label}\n%%EOF`);
}

async function makeUser(
  label: string,
  options: {
    passwordHash?: string;
    state?: "ACTIVE" | "PENDING" | "INACTIVE";
    timezone?: string;
  } = {},
) {
  const user = await prisma.user.create({
    data: {
      email: `it-attach-${label}-${randomUUID()}@example.test`,
      name: "Synthetic Attachment Admin",
      role: "ADMIN",
      state: options.state ?? "ACTIVE",
      timezone: options.timezone ?? "Asia/Kolkata",
      passwordHash: options.passwordHash ?? null,
    },
  });
  createdUserIds.add(user.id);
  return user;
}

async function makeClient(actorId: string, label: string) {
  const brandName = `Attach Brand ${label} ${randomUUID()}`;
  const client = await prisma.client.create({
    data: {
      clientCode: `IA-${randomUUID().slice(0, 8)}`,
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

async function cleanupAll() {
  const clientIds = [...createdClientIds];
  const userIds = [...createdUserIds];
  let attachmentIds: string[] = [];
  if (clientIds.length > 0) {
    const attachments = await prisma.attachment.findMany({
      where: { clientId: { in: clientIds } },
      select: { id: true },
    });
    attachmentIds = attachments.map((row) => row.id);
  }
  const entityIds = [...clientIds, ...attachmentIds];
  const activityClauses: Array<Record<string, unknown>> = [];
  if (entityIds.length > 0) activityClauses.push({ entityId: { in: entityIds } });
  if (userIds.length > 0) activityClauses.push({ actorId: { in: userIds } });
  if (activityClauses.length > 0) {
    await prisma.activityLog.deleteMany({ where: { OR: activityClauses } });
  }
  if (clientIds.length > 0) {
    await prisma.attachment.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.callDraft.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.callLog.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.stageHistory.deleteMany({ where: { clientId: { in: clientIds } } });
    await prisma.clientService.deleteMany({ where: { clientId: { in: clientIds } } });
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
    const limitKeys: string[] = [];
    for (const userId of new Set([...userIds, ...usedRateLimitUserIds])) {
      limitKeys.push(await hashRateLimitKey(ATTACHMENT_UPLOAD_RATE_LIMIT_SCOPE, userId));
      limitKeys.push(await hashRateLimitKey(PERMANENT_DELETE_RATE_LIMIT_SCOPE, userId));
    }
    await prisma.authRateLimit.deleteMany({ where: { key: { in: limitKeys } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  createdClientIds.clear();
  createdUserIds.clear();
  usedRateLimitUserIds.clear();
}

beforeAll(() => {
  process.env.AUTH_SECRET = TEST_SECRET;
  databaseUrl = getTestDatabaseUrl();
  runTestMigrations(databaseUrl);
  prisma = createNodePrismaClient(databaseUrl);
  (globalThis as TestGlobals).__attachmentTestPrisma = prisma;
});

beforeEach(() => {
  storage = new MemoryAttachmentStorage();
  (globalThis as TestGlobals).__attachmentTestStorage = storage;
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

function multipartRequest(
  path: string,
  options: {
    clientId?: string;
    filename?: string;
    mimeType?: string;
    bytes?: Uint8Array;
    cookie?: string;
    origin?: string | null;
    secFetchSite?: string;
    headers?: Record<string, string>;
    bodyOverride?: BodyInit;
    contentTypeOverride?: string;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (options.origin !== null) headers.origin = options.origin ?? "http://localhost:3000";
  if (options.cookie) headers.cookie = options.cookie;
  if (options.secFetchSite) headers["sec-fetch-site"] = options.secFetchSite;
  if (options.headers) Object.assign(headers, options.headers);
  if (options.contentTypeOverride) headers["content-type"] = options.contentTypeOverride;

  if (options.bodyOverride !== undefined) {
    return new Request(`http://localhost:3000${path}`, {
      method: "POST",
      headers,
      body: options.bodyOverride,
    });
  }
  const bytes = options.bytes ?? pdfBytes();
  const form = new FormData();
  form.set("clientId", options.clientId ?? "");
  form.set(
    "file",
    new File(
      [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
      options.filename ?? "Brief.pdf",
      { type: options.mimeType ?? "application/pdf" },
    ),
  );
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers,
    body: form,
  });
}

function getRequest(path: string, cookie?: string) {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  return new Request(`http://localhost:3000${path}`, { method: "GET", headers });
}

function jsonPost(path: string, cookie: string, body: unknown, origin = "http://localhost:3000") {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      cookie,
    },
    body: JSON.stringify(body),
  });
}

function purgeInput(
  entityType: "Attachment" | "Client",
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

async function uploadViaRoute(
  cookie: string,
  clientId: string,
  options: {
    filename?: string;
    mimeType?: string;
    bytes?: Uint8Array;
    origin?: string | null;
    secFetchSite?: string;
  } = {},
) {
  return uploadAttachmentsRoute(
    multipartRequest("/api/attachments", {
      clientId,
      cookie,
      ...options,
    }),
  );
}

async function downloadViaRoute(attachmentId: string, cookie?: string) {
  return downloadRoute(getRequest(`/api/attachments/${attachmentId}/download`, cookie), {
    params: Promise.resolve({ id: attachmentId }),
  });
}

async function recoverViaRoute(
  attachmentId: string,
  cookie: string,
  options: { origin?: string } = {},
) {
  return recoverRoute(
    jsonPost(
      `/api/attachments/${attachmentId}/recover`,
      cookie,
      {},
      options.origin ?? "http://localhost:3000",
    ),
    { params: Promise.resolve({ id: attachmentId }) },
  );
}

function mixedCaseBoundaryRequest(
  path: string,
  options: {
    clientId: string;
    cookie: string;
    filename?: string;
    bytes?: Uint8Array;
  },
) {
  // Browser-style multipart boundary is mixed case and therefore
  // case-sensitive; only the media type may be normalized.
  const boundary = "----WebKitFormBoundaryAbCdEfGhIjKlMnOpQrStUv";
  const bytes = options.bytes ?? pdfBytes("mixed boundary");
  const encoder = new TextEncoder();
  const prefix = encoder.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="clientId"\r\n\r\n${options.clientId}\r\n` +
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${options.filename ?? "Mixed.pdf"}"\r\n` +
      `Content-Type: application/pdf\r\n\r\n`,
  );
  const suffix = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(prefix.byteLength + bytes.byteLength + suffix.byteLength);
  body.set(prefix, 0);
  body.set(bytes, prefix.byteLength);
  body.set(suffix, prefix.byteLength + bytes.byteLength);
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: {
      origin: "http://localhost:3000",
      cookie: options.cookie,
      "content-type": `Multipart/Form-Data; boundary=${boundary}`,
    },
    body,
  });
}

function storageUnavailableForTests() {
  (globalThis as TestGlobals).__attachmentTestStorage = undefined;
}

describe("attachment upload validation, origin and auth guards", () => {
  it("enforces active admin, same-origin multipart, validation and safe response fields", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("upload", { passwordHash });
    const inactive = await makeUser("upload-inactive", { state: "INACTIVE" });
    const cookie = await cookieFor(actor.id);
    const inactiveCookie = await cookieFor(inactive.id);
    const client = await makeClient(actor.id, "Upload");

    const unauth = await listAttachmentsRoute(
      getRequest(`/api/attachments?clientId=${client.id}`),
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toContain("no-store");
    expect(await unauth.json()).toMatchObject({ code: "UNAUTHENTICATED" });

    const inactiveList = await listAttachmentsRoute(
      getRequest(`/api/attachments?clientId=${client.id}`, inactiveCookie),
    );
    expect(inactiveList.status).toBe(401);

    const directInactive = await listClientAttachments(
      db(),
      { userId: inactive.id },
      { clientId: client.id },
    ).catch((error: unknown) => error);
    expect(directInactive).toBeInstanceOf(PermissionError);
    expect((directInactive as PermissionError).status).toBe(403);

    // Cross-origin and missing-origin multipart uploads are denied.
    const crossOrigin = await uploadViaRoute(cookie, client.id, {
      origin: "http://evil.example",
    });
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toMatchObject({ code: "ORIGIN_NOT_ALLOWED" });

    const missingOrigin = await uploadViaRoute(cookie, client.id, { origin: null });
    expect(missingOrigin.status).toBe(403);

    const crossSite = await uploadViaRoute(cookie, client.id, {
      secFetchSite: "cross-site",
    });
    expect(crossSite.status).toBe(403);

    // JSON-only guard is not used: multipart requires multipart, JSON rejected.
    const jsonUpload = await uploadAttachmentsRoute(
      jsonPost("/api/attachments", cookie, { clientId: client.id }),
    );
    expect(jsonUpload.status).toBe(415);
    expect(await jsonUpload.json()).toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });

    const badMultipart = await uploadAttachmentsRoute(
      multipartRequest("/api/attachments", {
        cookie,
        contentTypeOverride: "multipart/form-data",
        bodyOverride: "not-multipart",
      }),
    );
    expect(badMultipart.status).toBe(400);
    expect(await badMultipart.json()).toMatchObject({ code: "INVALID_INPUT" });

    const validBytes = pdfBytes("valid upload");
    const uploaded = await uploadViaRoute(cookie, client.id, {
      filename: "Sensitive Client Brief.pdf",
      bytes: validBytes,
    });
    expect(uploaded.status).toBe(201);
    expect(uploaded.headers.get("cache-control")).toContain("no-store");
    const uploadedBody = await uploaded.json();
    expect(uploadedBody.ok).toBe(true);
    const item = uploadedBody.attachment;
    expect(item).toMatchObject({
      clientId: client.id,
      name: "Sensitive Client Brief.pdf",
      mimeType: "application/pdf",
      sizeBytes: validBytes.byteLength,
      version: 1,
    });
    expect(item.uploadedBy).toEqual({ id: actor.id, name: actor.name });
    expect(item).not.toHaveProperty("storageKey");
    expect(item).not.toHaveProperty("uploadedById");
    const uploadJson = JSON.stringify(uploadedBody);
    expect(uploadJson).not.toContain("storageKey");
    expect(uploadJson).not.toContain("passwordHash");
    expect(uploadJson).not.toContain(TEST_PASSWORD);

    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: item.id } });
    expect(row.storageState).toBe("READY");
    expect(row.storageKey).toMatch(/^attachments\/[0-9a-f]{64}$/);
    expect(row.storageKey).not.toContain("Sensitive");
    expect(storage.objects.size).toBe(1);
    const stored = storage.objects.get(row.storageKey);
    expect(stored?.contentType).toBe("application/pdf");
    expect(Array.from(stored?.bytes ?? [])).toEqual(Array.from(validBytes));

    const audit = await prisma.activityLog.findFirstOrThrow({
      where: { entityType: "Attachment", entityId: item.id, action: "attachment.uploaded" },
    });
    expect(audit.metadata).toEqual({
      clientId: client.id,
      mimeType: "application/pdf",
      sizeBytes: validBytes.byteLength,
    });
    const auditJson = JSON.stringify(audit);
    expect(auditJson).not.toContain(row.storageKey);
    expect(auditJson).not.toContain("Sensitive Client Brief");
    expect(auditJson).not.toContain(TEST_PASSWORD);

    // List exposes only safe metadata.
    const listed = await listAttachmentsRoute(
      getRequest(`/api/attachments?clientId=${client.id}`, cookie),
    );
    expect(listed.status).toBe(200);
    const listedBody = await listed.json();
    expect(listedBody.total).toBe(1);
    expect(listedBody.items).toHaveLength(1);
    expect(listedBody.items[0]).not.toHaveProperty("storageKey");
    expect(JSON.stringify(listedBody)).not.toContain(row.storageKey);

    // Missing/deleted client masking and validation failures.
    const beforeCount = await prisma.attachment.count({ where: { clientId: client.id } });
    const missingClient = await uploadViaRoute(cookie, `missing-${randomUUID()}`);
    expect(missingClient.status).toBe(404);

    const pathName = await uploadViaRoute(cookie, client.id, { filename: "../evil.pdf" });
    expect(pathName.status).toBe(400);
    expect(await pathName.json()).toMatchObject({ code: "INVALID_FILENAME" });

    const crlfName = await uploadViaRoute(cookie, client.id, {
      filename: "bad\r\nname.pdf",
    });
    expect(crlfName.status).toBe(400);

    const unsupported = await uploadViaRoute(cookie, client.id, {
      filename: "page.html",
      mimeType: "text/html",
      bytes: new TextEncoder().encode("<script>alert(1)</script>"),
    });
    expect(unsupported.status).toBe(415);
    expect(await unsupported.json()).toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });

    const extensionMismatch = await uploadViaRoute(cookie, client.id, {
      filename: "brief.png",
      mimeType: "application/pdf",
      bytes: validBytes,
    });
    expect(extensionMismatch.status).toBe(415);
    expect(await extensionMismatch.json()).toMatchObject({ code: "FILE_TYPE_MISMATCH" });

    const signatureMismatch = await uploadViaRoute(cookie, client.id, {
      filename: "fake.pdf",
      mimeType: "application/pdf",
      bytes: new TextEncoder().encode("not a pdf at all"),
    });
    expect(signatureMismatch.status).toBe(415);
    expect(await signatureMismatch.json()).toMatchObject({ code: "FILE_CONTENT_MISMATCH" });

    expect(
      await prisma.attachment.count({ where: { clientId: client.id } }),
    ).toBe(beforeCount);

    // Service-level byte ceiling rejects oversize content before any metadata/object write.
    const oversize = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
    oversize.set(pdfBytes());
    const tooLarge = await uploadAttachment(
      db(),
      { userId: actor.id },
      { clientId: client.id, filename: "huge.pdf", mimeType: "application/pdf", bytes: oversize },
      storage,
    ).catch((error: unknown) => error);
    expect(tooLarge).toBeInstanceOf(AttachmentServiceError);
    expect(tooLarge).toMatchObject({ status: 413, code: "FILE_TOO_LARGE" });

    // Soft-deleted parent client masks upload and list.
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const deletedUpload = await uploadViaRoute(cookie, client.id);
    expect(deletedUpload.status).toBe(404);
    const deletedList = await listAttachmentsRoute(
      getRequest(`/api/attachments?clientId=${client.id}`, cookie),
    );
    expect(deletedList.status).toBe(404);

    // Missing storage binding fails safely without creating metadata.
    storageUnavailableForTests();
    const unavailableUpload = await uploadViaRoute(cookie, client.id);
    expect(unavailableUpload.status).toBe(503);
    expect(await unavailableUpload.json()).toMatchObject({ code: "STORAGE_UNAVAILABLE" });
    expect(MAX_ATTACHMENT_REQUEST_BYTES).toBeGreaterThan(MAX_ATTACHMENT_BYTES);
  });

  it("accepts a real multipart body with a browser-style mixed-case boundary and mixed-case media type", async () => {
    const actor = await makeUser("mixed-boundary");
    const cookie = await cookieFor(actor.id);
    const client = await makeClient(actor.id, "Mixed Boundary");
    const bytes = pdfBytes("real mixed-case boundary upload");

    const response = await uploadAttachmentsRoute(
      mixedCaseBoundaryRequest("/api/attachments", {
        clientId: client.id,
        cookie,
        filename: "Browser Upload.pdf",
        bytes,
      }),
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.attachment).toMatchObject({
      clientId: client.id,
      name: "Browser Upload.pdf",
      mimeType: "application/pdf",
      sizeBytes: bytes.byteLength,
      version: 1,
    });
    const row = await prisma.attachment.findUniqueOrThrow({
      where: { id: body.attachment.id },
    });
    expect(row.storageState).toBe("READY");
    expect(Array.from(storage.objects.get(row.storageKey)?.bytes ?? [])).toEqual(
      Array.from(bytes),
    );
  });
});

describe("authorized private download, masking and Trash retention", () => {
  it("streams with hardened headers and blocks deleted or parent-masked objects without enumeration", async () => {
    const actor = await makeUser("download", { timezone: "America/New_York" });
    const inactive = await makeUser("download-inactive", { state: "INACTIVE" });
    const cookie = await cookieFor(actor.id);
    const inactiveCookie = await cookieFor(inactive.id);
    const client = await makeClient(actor.id, "Download");
    const bytes = pdfBytes("download payload");
    const uploaded = await uploadViaRoute(cookie, client.id, {
      filename: "Résumé brief.pdf",
      bytes,
    });
    const item = (await uploaded.json()).attachment as { id: string; version: number };

    const downloaded = await downloadViaRoute(item.id, cookie);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("cache-control")).toContain("no-store");
    expect(downloaded.headers.get("pragma")).toContain("no-cache");
    expect(downloaded.headers.get("x-content-type-options")).toBe("nosniff");
    expect(downloaded.headers.get("content-type")).toBe("application/pdf");
    expect(downloaded.headers.get("content-disposition")).toMatch(
      /^attachment; filename=".+"; filename\*=UTF-8''.+$/,
    );
    expect(downloaded.headers.get("content-disposition")).toContain("filename*=UTF-8''");
    expect(downloaded.headers.get("content-disposition")).not.toContain("\n");
    expect(downloaded.headers.get("content-disposition")).not.toContain("\r");
    const downloadedBytes = new Uint8Array(await downloaded.arrayBuffer());
    expect(Array.from(downloadedBytes)).toEqual(Array.from(bytes));

    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: item.id } });
    expect(JSON.stringify([...downloaded.headers])).not.toContain(row.storageKey);
    expect(JSON.stringify([...downloaded.headers])).not.toContain("passwordHash");

    const downloadAudit = await prisma.activityLog.findFirstOrThrow({
      where: { entityType: "Attachment", entityId: item.id, action: "attachment.downloaded" },
    });
    expect(downloadAudit.metadata).toEqual({
      clientId: client.id,
      mimeType: "application/pdf",
      sizeBytes: bytes.byteLength,
    });
    expect(JSON.stringify(downloadAudit)).not.toContain(row.storageKey);

    // Unauthenticated / inactive denied.
    expect((await downloadViaRoute(item.id)).status).toBe(401);
    expect((await downloadViaRoute(item.id, inactiveCookie)).status).toBe(401);

    // Unknown id and hidden rows share a generic 404 and do not touch storage.
    const getCallsBefore = storage.getCalls;
    const unknown = await downloadViaRoute(`unknown-${randomUUID()}`, cookie);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: "NOT_FOUND" });
    expect(storage.getCalls).toBe(getCallsBefore);

    // Soft delete attachment via Trash API retains the private object.
    const softDeleteResponse = await softDeleteRoute(
      jsonPost("/api/trash/soft-delete", cookie, {
        entityType: "Attachment",
        entityId: item.id,
        expectedVersion: item.version,
      }),
    );
    expect(softDeleteResponse.status).toBe(200);
    expect(storage.objects.has(row.storageKey)).toBe(true);

    const hiddenDownload = await downloadViaRoute(item.id, cookie);
    expect(hiddenDownload.status).toBe(404);
    expect(storage.getCalls).toBe(getCallsBefore);
    const listWhileDeleted = await listAttachmentsRoute(
      getRequest(`/api/attachments?clientId=${client.id}`, cookie),
    );
    expect((await listWhileDeleted.json()).items).toHaveLength(0);

    const trash = await listTrashRoute(getRequest("/api/trash?page=1&pageSize=100", cookie));
    expect(trash.status).toBe(200);
    const trashBody = await trash.json();
    expect(trashBody.timezone).toBe("America/New_York");
    const trashItem = trashBody.items.find(
      (entry: { entityType: string; id: string }) =>
        entry.entityType === "Attachment" && entry.id === item.id,
    );
    expect(trashItem).toMatchObject({
      restorable: true,
      parentDeleted: false,
      permanentDeletion: {
        eligible: true,
        blockedReason: null,
        warning: ATTACHMENT_PERMANENT_DELETE_WARNING,
        confirmation: `Attachment:${item.id}`,
      },
    });
    expect(JSON.stringify(trashBody)).not.toContain(row.storageKey);

    // Parent mask: client in Trash hides child download with same generic 404.
    const clientFresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    const restoreAttachment = await restoreRoute(
      jsonPost("/api/trash/restore", cookie, {
        entityType: "Attachment",
        entityId: item.id,
        expectedVersion: item.version + 1,
      }),
    );
    expect(restoreAttachment.status).toBe(200);
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: clientFresh.version },
      { now: FIXED_NOW },
    );
    const maskedDownload = await downloadViaRoute(item.id, cookie);
    expect(maskedDownload.status).toBe(404);
    expect(await maskedDownload.json()).toMatchObject({ error: "Record not found.", code: "NOT_FOUND" });
    expect(storage.getCalls).toBe(getCallsBefore);
    expect(storage.objects.has(row.storageKey)).toBe(true);

    // Restore parent client and attachment again: download works.
    await restoreRecord(
      db(),
      { userId: actor.id },
      {
        entityType: "Client",
        entityId: client.id,
        expectedVersion: clientFresh.version + 1,
      },
      { now: FIXED_NOW },
    );
    const downloadedAgain = await downloadViaRoute(item.id, cookie);
    expect(downloadedAgain.status).toBe(200);

    // Storage read failure maps to 503 without leaking the key.
    storage.failNextGet = true;
    const getFailure = await downloadViaRoute(item.id, cookie);
    expect(getFailure.status).toBe(503);
    const getFailureJson = JSON.stringify(await getFailure.json());
    expect(getFailureJson).toContain("STORAGE_UNAVAILABLE");
    expect(getFailureJson).not.toContain(row.storageKey);
  });
});

describe("upload failure, finalize concurrency and durable pending intent", () => {
  it("cleans up a failed R2 put and allows a clean retry without leaking objects", async () => {
    const actor = await makeUser("put-fail");
    const cookie = await cookieFor(actor.id);
    const client = await makeClient(actor.id, "Put Fail");

    storage.failNextPut = true;
    const failed = await uploadViaRoute(cookie, client.id, { filename: "retry.pdf" });
    expect(failed.status).toBe(503);
    const failedJson = JSON.stringify(await failed.json());
    expect(failedJson).toContain("UPLOAD_FAILED");
    expect(failedJson).not.toContain("storageKey");
    expect(await prisma.attachment.count({ where: { clientId: client.id } })).toBe(0);
    expect(storage.objects.size).toBe(0);
    expect(
      await prisma.activityLog.count({
        where: { actorId: actor.id, action: "attachment.uploaded" },
      }),
    ).toBe(0);

    const retried = await uploadViaRoute(cookie, client.id, { filename: "retry.pdf" });
    expect(retried.status).toBe(201);
    const retryBody = await retried.json();
    const row = await prisma.attachment.findUniqueOrThrow({
      where: { id: retryBody.attachment.id },
    });
    expect(row.storageState).toBe("READY");
    expect(storage.objects.size).toBe(1);
    expect(storage.keysSeen.length).toBeGreaterThanOrEqual(2);
    expect(storage.keysSeen[0]).not.toBe(storage.keysSeen[storage.keysSeen.length - 1]);
    expect(
      await prisma.activityLog.count({
        where: { actorId: actor.id, action: "attachment.uploaded" },
      }),
    ).toBe(1);
  });

  it("does not finalize an upload when the parent is moved to Trash during the R2 put", async () => {
    const actor = await makeUser("finalize-trash");
    const cookie = await cookieFor(actor.id);
    const client = await makeClient(actor.id, "Finalize Trash");

    storage.onPut = async () => {
      const fresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
      await softDeleteRecord(
        db(),
        { userId: actor.id },
        { entityType: "Client", entityId: client.id, expectedVersion: fresh.version },
        { now: FIXED_NOW },
      );
    };
    const result = await uploadViaRoute(cookie, client.id, { filename: "raced.pdf" });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: "PARENT_DELETED" });
    expect(storage.objects.size).toBe(0);
    expect(await prisma.attachment.count({ where: { clientId: client.id } })).toBe(0);
    expect(
      await prisma.activityLog.count({
        where: { actorId: actor.id, action: "attachment.uploaded" },
      }),
    ).toBe(0);
  });

  it("keeps a hidden durable PENDING row when finalize cleanup cannot delete the object", async () => {
    const actor = await makeUser("finalize-pending");
    const cookie = await cookieFor(actor.id);
    const client = await makeClient(actor.id, "Finalize Pending");

    storage.onPut = async () => {
      storage.failNextDelete = true;
      const fresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
      await softDeleteRecord(
        db(),
        { userId: actor.id },
        { entityType: "Client", entityId: client.id, expectedVersion: fresh.version },
        { now: FIXED_NOW },
      );
    };
    const result = await uploadViaRoute(cookie, client.id, { filename: "pending.pdf" });
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ code: "UPLOAD_FAILED" });

    const rows = await prisma.attachment.findMany({ where: { clientId: client.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.storageState).toBe("PENDING");
    // The object may still exist in the bucket, but it is never listed or
    // downloadable because the row isn't READY and has no visible parent.
    expect(storage.objects.size).toBe(1);
    const list = await listClientAttachments(
      db(),
      { userId: actor.id },
      { clientId: client.id },
    ).catch((error: unknown) => error);
    expect(list).toBeInstanceOf(AttachmentServiceError);
    expect(list).toMatchObject({ status: 404 });
    const download = await downloadViaRoute(rows[0]!.id, cookie);
    expect(download.status).toBe(404);
    expect(storage.getCalls).toBe(0);
  });

  it("keeps a committed READY row and its object when finalization reports an ambiguous outcome", async () => {
    const actor = await makeUser("ambiguous-finalize");
    const client = await makeClient(actor.id, "Ambiguous Finalize");
    const bytes = pdfBytes("ambiguous finalize commit");
    const prismaLike = prisma as unknown as object;
    let transactionCalls = 0;
    let throwAfterFinalize = true;
    const ambiguousDb = new Proxy(prismaLike, {
      get(target, prop) {
        if (prop === "$transaction") {
          return async (...args: unknown[]) => {
            transactionCalls += 1;
            const call = transactionCalls;
            const tx = (target as { $transaction: (...a: unknown[]) => Promise<unknown> })
              .$transaction;
            const result = await Reflect.apply(tx, prisma, args);
            // Simulate a transaction that committed READY but whose response
            // was lost to the caller.
            if (throwAfterFinalize && call === 2) {
              throwAfterFinalize = false;
              throw new Error("simulated ambiguous finalize commit");
            }
            return result;
          };
        }
        const value = Reflect.get(target, prop, prisma);
        return typeof value === "function" ? value.bind(prisma) : value;
      },
    });

    const result = await uploadAttachment(
      ambiguousDb,
      { userId: actor.id },
      {
        clientId: client.id,
        filename: "Ambiguous.pdf",
        mimeType: "application/pdf",
        bytes,
      },
      storage,
    );
    expect(result.ok).toBe(true);
    expect(result.attachment).toMatchObject({ name: "Ambiguous.pdf", version: 1 });
    const row = await prisma.attachment.findUniqueOrThrow({
      where: { id: result.attachment.id },
    });
    expect(row.storageState).toBe("READY");
    expect(row.uploadLeaseExpiresAt).toBeNull();
    expect(storage.objects.has(row.storageKey)).toBe(true);
    expect(Array.from(storage.objects.get(row.storageKey)?.bytes ?? [])).toEqual(
      Array.from(bytes),
    );
    expect(storage.deleteCalls).toBe(0);
    expect(
      await prisma.activityLog.count({
        where: { entityType: "Attachment", entityId: row.id, action: "attachment.uploaded" },
      }),
    ).toBe(1);
  });
});

describe("abandoned pending upload recovery, active-upload guard and Trash compatibility", () => {
  it("guards active in-flight uploads, fails closed on cleanup failure and recovers expired PENDING intent", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("pending-recover", { passwordHash });
    usedRateLimitUserIds.add(actor.id);
    const inactive = await makeUser("pending-recover-inactive", { state: "INACTIVE" });
    const cookie = await cookieFor(actor.id);
    const inactiveCookie = await cookieFor(inactive.id);
    const client = await makeClient(actor.id, "Pending Recover");
    const bytes = pdfBytes("abandoned pending upload");
    const storageKey = `attachments/${randomUUID().replace(/-/g, "")}${randomUUID().replace(/-/g, "")}`;
    storage.objects.set(storageKey, { bytes, contentType: "application/pdf" });

    const pendingRow = await prisma.attachment.create({
      data: {
        storageKey,
        name: "Abandoned.pdf",
        mimeType: "application/pdf",
        sizeBytes: bytes.byteLength,
        clientId: client.id,
        uploadedById: actor.id,
        storageState: "PENDING",
        uploadLeaseExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
      },
    });

    // PENDING intent is hidden from listing/download and cannot be trashed.
    const listed = await listAttachmentsRoute(
      getRequest(`/api/attachments?clientId=${client.id}`, cookie),
    );
    expect(listed.status).toBe(200);
    expect((await listed.json()).items).toHaveLength(0);
    const hiddenDownload = await downloadViaRoute(pendingRow.id, cookie);
    expect(hiddenDownload.status).toBe(404);
    expect(storage.getCalls).toBe(0);
    const softDeletePending = await softDeleteRoute(
      jsonPost("/api/trash/soft-delete", cookie, {
        entityType: "Attachment",
        entityId: pendingRow.id,
        expectedVersion: pendingRow.version,
      }),
    );
    expect(softDeletePending.status).toBe(409);
    expect(await softDeletePending.json()).toMatchObject({ code: "ATTACHMENT_NOT_READY" });

    // Auth, CSRF and origin controls apply to the cleanup path.
    const unauth = await recoverViaRoute(pendingRow.id, "");
    expect(unauth.status).toBe(401);
    const inactiveAttempt = await recoverViaRoute(pendingRow.id, inactiveCookie);
    expect(inactiveAttempt.status).toBe(401);
    const crossOrigin = await recoverViaRoute(pendingRow.id, cookie, {
      origin: "http://evil.example",
    });
    expect(crossOrigin.status).toBe(403);
    expect(storage.deleteCalls).toBe(0);

    // Unexpired lease means upload may still be in flight: cleanup refuses.
    const activeLease = await recoverViaRoute(pendingRow.id, cookie);
    expect(activeLease.status).toBe(409);
    expect(await activeLease.json()).toMatchObject({ code: "UPLOAD_IN_PROGRESS" });
    expect(storage.deleteCalls).toBe(0);
    expect(storage.objects.has(storageKey)).toBe(true);
    expect(
      (await prisma.attachment.findUniqueOrThrow({ where: { id: pendingRow.id } })).storageState,
    ).toBe("PENDING");

    // Expired lease: abandoned intent becomes eligible for controlled cleanup.
    await prisma.attachment.update({
      where: { id: pendingRow.id },
      data: { uploadLeaseExpiresAt: new Date(Date.now() - 60_000) },
    });

    // Parent client in Trash remains blocked while pending metadata exists.
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const clientFresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    const blockedClient = await permanentDeleteRoute(
      jsonPost(
        "/api/trash/permanent-delete",
        cookie,
        purgeInput("Client", client.id, clientFresh.version),
      ),
    );
    expect(blockedClient.status).toBe(409);
    expect(await blockedClient.json()).toMatchObject({ code: "CLIENT_HAS_ATTACHMENTS" });

    // R2 delete failure leaves durable PENDING metadata and is retryable.
    storage.failNextDelete = true;
    const failedCleanup = await recoverViaRoute(pendingRow.id, cookie);
    expect(failedCleanup.status).toBe(503);
    const failedBody = await failedCleanup.json();
    expect(failedBody).toMatchObject({
      code: "ATTACHMENT_CLEANUP_RETRY",
      retryable: true,
    });
    expect(JSON.stringify(failedBody)).not.toContain(storageKey);
    expect(storage.objects.has(storageKey)).toBe(true);
    expect(
      (await prisma.attachment.findUniqueOrThrow({ where: { id: pendingRow.id } })).storageState,
    ).toBe("PENDING");
    expect(
      await prisma.activityLog.count({
        where: { entityType: "Attachment", entityId: pendingRow.id },
      }),
    ).toBe(0);

    // Retry completes idempotently, removes object then metadata and audits
    // minimal metadata without exposing the object key.
    const recovered = await recoverViaRoute(pendingRow.id, cookie);
    expect(recovered.status).toBe(200);
    const recoveredBody = await recovered.json();
    expect(recoveredBody).toMatchObject({
      ok: true,
      attachmentId: pendingRow.id,
      cleaned: true,
    });
    expect(JSON.stringify(recoveredBody)).not.toContain(storageKey);
    expect(await prisma.attachment.count({ where: { id: pendingRow.id } })).toBe(0);
    expect(storage.objects.has(storageKey)).toBe(false);
    const cleanupAudit = await prisma.activityLog.findFirstOrThrow({
      where: {
        entityType: "Attachment",
        entityId: pendingRow.id,
        action: "attachment.pending_cleaned",
      },
    });
    expect(cleanupAudit.metadata).toEqual({ clientId: client.id });
    expect(JSON.stringify(cleanupAudit)).not.toContain(storageKey);

    // A second cleanup is masked as not found and cannot touch storage.
    const deleteCallsBefore = storage.deleteCalls;
    const gone = await recoverViaRoute(pendingRow.id, cookie);
    expect(gone.status).toBe(404);
    expect(storage.deleteCalls).toBe(deleteCallsBefore);

    // Parent client can now be permanently deleted.
    const clientPurged = await permanentDeleteRoute(
      jsonPost(
        "/api/trash/permanent-delete",
        cookie,
        purgeInput("Client", client.id, clientFresh.version),
      ),
    );
    expect(clientPurged.status).toBe(200);
    expect(await prisma.client.count({ where: { id: client.id } })).toBe(0);
  });
});

describe("permanent attachment purge, interruption, retry and parent guard", () => {
  it("persists PURGE_PENDING before deleting, retries after R2 failure, audits after removal and unblocks client purge", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("purge", { passwordHash });
    usedRateLimitUserIds.add(actor.id);
    const cookie = await cookieFor(actor.id);
    const client = await makeClient(actor.id, "Purge");

    const uploaded = await uploadViaRoute(cookie, client.id, {
      filename: "Purge Target.pdf",
    });
    expect(uploaded.status).toBe(201);
    const item = (await uploaded.json()).attachment as { id: string; version: number };
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: item.id } });
    const storageKey = row.storageKey;

    const softAttachment = await softDeleteRoute(
      jsonPost("/api/trash/soft-delete", cookie, {
        entityType: "Attachment",
        entityId: item.id,
        expectedVersion: item.version,
      }),
    );
    expect(softAttachment.status).toBe(200);
    const deletedAttachment = await prisma.attachment.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(storage.objects.has(storageKey)).toBe(true);

    // Wrong confirmation and password leave READY state untouched.
    const wrongConfirmation = await permanentDeleteRoute(
      jsonPost("/api/trash/permanent-delete", cookie, {
        ...purgeInput("Attachment", item.id, deletedAttachment.version),
        confirmation: `Attachment:${client.id}`,
      }),
    );
    expect(wrongConfirmation.status).toBe(400);
    const wrongPassword = await permanentDeleteRoute(
      jsonPost("/api/trash/permanent-delete", cookie, {
        ...purgeInput("Attachment", item.id, deletedAttachment.version),
        password: "Wrong-Synthetic-Pass-999!",
      }),
    );
    expect(wrongPassword.status).toBe(403);
    expect(
      (await prisma.attachment.findUniqueOrThrow({ where: { id: item.id } })).storageState,
    ).toBe("READY");

    // Client in Trash stays blocked while the attachment row exists.
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      {
        entityType: "Client",
        entityId: client.id,
        expectedVersion: client.version,
      },
      { now: FIXED_NOW },
    );
    const clientFresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    const blockedClient = await permanentDeleteRoute(
      jsonPost("/api/trash/permanent-delete", cookie, purgeInput("Client", client.id, clientFresh.version)),
    );
    expect(blockedClient.status).toBe(409);
    expect(await blockedClient.json()).toMatchObject({ code: "CLIENT_HAS_ATTACHMENTS" });
    expect(await prisma.client.count({ where: { id: client.id } })).toBe(1);

    // Simulate an R2 delete failure: durable PURGE_PENDING remains, no audit,
    // restore and download are blocked, retry is available.
    storage.failNextDelete = true;
    const interrupted = await permanentDeleteRoute(
      jsonPost(
        "/api/trash/permanent-delete",
        cookie,
        purgeInput("Attachment", item.id, deletedAttachment.version),
      ),
    );
    expect(interrupted.status).toBe(503);
    const interruptedBody = await interrupted.json();
    expect(interruptedBody).toMatchObject({
      code: "ATTACHMENT_PURGE_RETRY",
      retryable: true,
    });
    expect(JSON.stringify(interruptedBody)).not.toContain(storageKey);

    const pendingRow = await prisma.attachment.findUniqueOrThrow({ where: { id: item.id } });
    expect(pendingRow.storageState).toBe("PURGE_PENDING");
    expect(pendingRow.version).toBe(deletedAttachment.version);
    expect(storage.objects.has(storageKey)).toBe(true);
    expect(
      await prisma.activityLog.count({
        where: { entityType: "Attachment", entityId: item.id, action: "trash.permanently_deleted" },
      }),
    ).toBe(0);

    const blockedRestore = await restoreRoute(
      jsonPost("/api/trash/restore", cookie, {
        entityType: "Attachment",
        entityId: item.id,
        expectedVersion: pendingRow.version,
      }),
    );
    expect(blockedRestore.status).toBe(409);
    expect(await blockedRestore.json()).toMatchObject({ code: "PURGE_PENDING" });

    const getCallsBefore = storage.getCalls;
    const blockedDownload = await downloadViaRoute(item.id, cookie);
    expect(blockedDownload.status).toBe(404);
    expect(storage.getCalls).toBe(getCallsBefore);

    const trashAfterFailure = await listTrashRoute(
      getRequest("/api/trash?type=Attachment&page=1&pageSize=100", cookie),
    );
    const trashJson = await trashAfterFailure.json();
    const pendingItem = trashJson.items.find(
      (entry: { id: string }) => entry.id === item.id,
    );
    expect(pendingItem).toMatchObject({
      restorable: false,
      restoreBlockedReason: "PURGE_PENDING",
      restoreWarning: PURGE_PENDING_RESTORE_WARNING,
      permanentDeletion: { eligible: true, blockedReason: null },
    });

    // Retry with the same confirmation/version completes idempotently.
    const retried = await permanentDeleteRoute(
      jsonPost(
        "/api/trash/permanent-delete",
        cookie,
        purgeInput("Attachment", item.id, deletedAttachment.version),
      ),
    );
    expect(retried.status).toBe(200);
    const retriedBody = await retried.json();
    expect(retriedBody).toMatchObject({
      ok: true,
      entityType: "Attachment",
      entityId: item.id,
      counts: { attachments: 1 },
    });
    expect(JSON.stringify(retriedBody)).not.toContain(storageKey);
    expect(await prisma.attachment.count({ where: { id: item.id } })).toBe(0);
    expect(storage.objects.has(storageKey)).toBe(false);

    const audits = await prisma.activityLog.findMany({
      where: {
        entityType: "Attachment",
        entityId: item.id,
        action: "trash.permanently_deleted",
      },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata).toEqual({
      entityType: "Attachment",
      counts: { attachments: 1 },
    });
    const auditJson = JSON.stringify(audits[0]);
    expect(auditJson).not.toContain(storageKey);
    expect(auditJson).not.toContain("Purge Target");
    expect(auditJson).not.toContain(TEST_PASSWORD);

    // Once every attachment row is gone, the deleted client can be purged.
    const clientPurged = await permanentDeleteRoute(
      jsonPost("/api/trash/permanent-delete", cookie, purgeInput("Client", client.id, clientFresh.version)),
    );
    expect(clientPurged.status).toBe(200);
    expect((await clientPurged.json()).counts).toMatchObject({ attachments: 0 });
    expect(await prisma.client.count({ where: { id: client.id } })).toBe(0);
  });

  it("keeps a client blocked until each attachment is independently purged and serializes concurrent purge attempts", async () => {
    const passwordHash = await hashPassword(TEST_PASSWORD);
    const actor = await makeUser("two-purge", { passwordHash });
    usedRateLimitUserIds.add(actor.id);
    const cookie = await cookieFor(actor.id);
    const client = await makeClient(actor.id, "Two Purge");

    const firstUpload = (await (
      await uploadViaRoute(cookie, client.id, { filename: "First.pdf" })
    ).json()).attachment as { id: string; version: number };
    const secondUpload = (await (
      await uploadViaRoute(cookie, client.id, { filename: "Second.pdf" })
    ).json()).attachment as { id: string; version: number };

    for (const attachment of [firstUpload, secondUpload]) {
      await softDeleteRecord(
        db(),
        { userId: actor.id },
        { entityType: "Attachment", entityId: attachment.id, expectedVersion: attachment.version },
        { now: FIXED_NOW },
      );
    }
    await softDeleteRecord(
      db(),
      { userId: actor.id },
      { entityType: "Client", entityId: client.id, expectedVersion: 0 },
      { now: FIXED_NOW },
    );
    const clientFresh = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    const firstRow = await prisma.attachment.findUniqueOrThrow({ where: { id: firstUpload.id } });
    const secondRow = await prisma.attachment.findUniqueOrThrow({ where: { id: secondUpload.id } });

    const purgeFirst = await permanentDeleteRoute(
      jsonPost("/api/trash/permanent-delete", cookie, purgeInput("Attachment", firstUpload.id, firstRow.version)),
    );
    expect(purgeFirst.status).toBe(200);

    const stillBlocked = await permanentDeleteRoute(
      jsonPost("/api/trash/permanent-delete", cookie, purgeInput("Client", client.id, clientFresh.version)),
    );
    expect(stillBlocked.status).toBe(409);
    expect(await stillBlocked.json()).toMatchObject({ code: "CLIENT_HAS_ATTACHMENTS" });

    // Concurrent purges of the second attachment: exactly one wins and audits.
    const results = await Promise.allSettled([
      permanentlyDeleteRecord(
        db(),
        { userId: actor.id },
        purgeInput("Attachment", secondUpload.id, secondRow.version),
        { storage },
      ),
      permanentlyDeleteRecord(
        db(),
        { userId: actor.id },
        purgeInput("Attachment", secondUpload.id, secondRow.version),
        { storage },
      ),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(TrashServiceError);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(await prisma.attachment.count({ where: { clientId: client.id } })).toBe(0);
    expect(storage.objects.size).toBe(0);
    expect(
      await prisma.activityLog.count({
        where: {
          entityType: "Attachment",
          entityId: secondUpload.id,
          action: "trash.permanently_deleted",
        },
      }),
    ).toBe(1);

    const clientPurged = await permanentDeleteRoute(
      jsonPost("/api/trash/permanent-delete", cookie, purgeInput("Client", client.id, clientFresh.version)),
    );
    expect(clientPurged.status).toBe(200);
    expect(await prisma.client.count({ where: { id: client.id } })).toBe(0);
  });
});
