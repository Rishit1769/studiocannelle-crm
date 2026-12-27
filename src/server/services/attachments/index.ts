import type { AuthDb } from "@/server/auth/session";
import { consumeRateLimit } from "@/server/auth/rate-limit";
import { PermissionError } from "@/server/permissions";
import type { AttachmentStorage } from "@/server/storage/r2";
import {
  buildContentDisposition,
  normalizeAttachmentMimeType,
  validateAttachmentFilename,
  validateAttachmentUpload,
} from "./validation";

export type AttachmentsDb = AuthDb;
export type AttachmentActor = { userId: string };

export const ATTACHMENT_UPLOAD_RATE_LIMIT = { limit: 60, windowMs: 10 * 60 * 1000 } as const;
export const ATTACHMENT_UPLOAD_RATE_LIMIT_SCOPE = "attachments.upload";
/**
 * Durable lease protecting an in-flight PENDING upload from concurrent
 * abandoned-upload cleanup. While the lease is unexpired, controlled cleanup
 * refuses to touch the row or its object.
 */
export const ATTACHMENT_UPLOAD_LEASE_MS = 15 * 60 * 1000;

export class AttachmentServiceError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AttachmentServiceError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type AttachmentItem = {
  id: string;
  clientId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  uploadedBy: { id: string; name: string } | null;
};

export type AttachmentListResponse = {
  items: AttachmentItem[];
  total: number;
};

export type AttachmentRecoveryResponse = {
  ok: true;
  attachmentId: string;
  cleaned: true;
};

export type AttachmentDownload = {
  contentType: string;
  filename: string;
  contentDisposition: string;
  stream: ReadableStream<Uint8Array>;
  sizeBytes: number;
};

type AttachmentItemRow = {
  id: string;
  clientId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  version: number;
  createdAt: Date | string;
  updatedAt: Date | string;
  uploadedBy: { id: string; name: string } | null;
};

const attachmentItemSelect = {
  id: true,
  clientId: true,
  name: true,
  mimeType: true,
  sizeBytes: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  uploadedBy: { select: { id: true, name: true } },
} as const;

function notFound(message = "Record not found."): AttachmentServiceError {
  return new AttachmentServiceError(404, "NOT_FOUND", message);
}

function toIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function toAttachmentItem(row: AttachmentItemRow): AttachmentItem {
  return {
    id: row.id,
    clientId: row.clientId,
    name: row.name,
    mimeType: row.mimeType,
    sizeBytes: Number(row.sizeBytes),
    version: Number(row.version),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    uploadedBy: row.uploadedBy ? { id: row.uploadedBy.id, name: row.uploadedBy.name } : null,
  };
}

async function assertActiveActor(db: AttachmentsDb, actor: AttachmentActor): Promise<void> {
  const user = (await db.user.findUnique({
    where: { id: actor.userId },
    select: { state: true, role: true },
  })) as { state: string; role: string } | null;
  if (!user) throw new PermissionError("Authentication required.", 401);
  if (user.state !== "ACTIVE" || user.role !== "ADMIN") {
    throw new PermissionError("Access denied.", 403);
  }
}

async function lockClientRow(tx: AttachmentsDb, clientId: string): Promise<boolean> {
  const rows = await tx.$queryRaw`
    SELECT id FROM Client WHERE id = ${clientId} FOR UPDATE
  `;
  return Array.isArray(rows) && rows.length > 0;
}

async function writeAudit(
  db: AttachmentsDb,
  input: {
    actorId: string;
    entityId: string;
    action: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  await db.activityLog.create({
    data: {
      actorId: input.actorId,
      entityType: "Attachment",
      entityId: input.entityId,
      action: input.action,
      metadata: input.metadata,
    },
  });
}

/**
 * Cryptographic random object key. Requesters can never supply or choose an
 * object key; only the opaque attachment id is ever accepted from a client.
 */
export function generateAttachmentStorageKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return `attachments/${hex}`;
}

function normalizeClientId(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AttachmentServiceError(400, "INVALID_INPUT", "A client id is required.");
  }
  const clientId = raw.trim();
  if (!clientId || clientId.length > 191) {
    throw new AttachmentServiceError(400, "INVALID_INPUT", "Invalid client id.");
  }
  return clientId;
}

async function clientVisible(db: AttachmentsDb, clientId: string): Promise<boolean> {
  const client = (await db.client.findUnique({
    where: { id: clientId },
    select: { id: true, deletedAt: true },
  })) as { id: string; deletedAt: Date | null } | null;
  return Boolean(client && client.deletedAt === null);
}

export async function listClientAttachments(
  db: AttachmentsDb,
  actor: AttachmentActor,
  input: { clientId: unknown },
): Promise<AttachmentListResponse> {
  await assertActiveActor(db, actor);
  const clientId = normalizeClientId(input.clientId);
  if (!(await clientVisible(db, clientId))) {
    throw notFound();
  }
  const rows = (await db.attachment.findMany({
    where: {
      clientId,
      deletedAt: null,
      storageState: "READY",
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: attachmentItemSelect,
  })) as AttachmentItemRow[];
  return {
    items: rows.map(toAttachmentItem),
    total: rows.length,
  };
}

type PendingCleanupOutcome =
  | { status: "cleaned" }
  | { status: "ready"; attachment: AttachmentItem | null }
  | { status: "not_pending" }
  | { status: "storage_failed" };

/**
 * Clean up a PENDING upload owned by the current request (after an R2 put or
 * finalization failure). The root Client row lock is held across the state
 * check and object deletion so a concurrently committed READY row can never
 * lose its object:
 *  - READY rows are never deleted; they are returned to the caller as a
 *    recovered success when finalization committed but its outcome was
 *    ambiguous.
 *  - PURGE_PENDING rows belong to the Trash purge path and are left alone.
 *  - Only a still-PENDING row has its object deleted (idempotently) and its
 *    metadata removed. If object deletion fails, the durable PENDING row stays
 *    hidden and retryable.
 */
async function cleanupOwnPendingUpload(
  db: AttachmentsDb,
  input: { attachmentId: string; storageKey: string; clientId: string },
  storage: AttachmentStorage,
): Promise<PendingCleanupOutcome> {
  try {
    return (await db.$transaction(async (tx: AttachmentsDb) => {
      const locked = await lockClientRow(tx, input.clientId);
      const row = (await tx.attachment.findUnique({
        where: { id: input.attachmentId },
        select: {
          id: true,
          clientId: true,
          storageKey: true,
          storageState: true,
        },
      })) as {
        id: string;
        clientId: string;
        storageKey: string;
        storageState: string;
      } | null;

      if (!row) {
        // No metadata remains; make sure an ambiguous object write cannot
        // leak. There is no READY row to protect in this branch.
        try {
          await storage.delete(input.storageKey);
          return { status: "cleaned" as const };
        } catch {
          return { status: "storage_failed" as const };
        }
      }

      if (row.storageState === "READY") {
        const readyRow = (await tx.attachment.findUnique({
          where: { id: row.id },
          select: attachmentItemSelect,
        })) as AttachmentItemRow | null;
        return {
          status: "ready" as const,
          attachment: readyRow ? toAttachmentItem(readyRow) : null,
        };
      }

      if (row.storageState !== "PENDING" || !locked || row.clientId !== input.clientId) {
        return { status: "not_pending" as const };
      }

      try {
        await storage.delete(row.storageKey);
      } catch {
        return { status: "storage_failed" as const };
      }
      const deleted = await tx.attachment.deleteMany({
        where: { id: row.id, storageState: "PENDING" },
      });
      if (deleted.count !== 1) {
        return { status: "not_pending" as const };
      }
      return { status: "cleaned" as const };
    })) as PendingCleanupOutcome;
  } catch {
    // Database/transaction outcome unknown: fail closed and preserve the
    // durable row/object state for an explicit retry.
    return { status: "storage_failed" };
  }
}

export async function uploadAttachment(
  db: AttachmentsDb,
  actor: AttachmentActor,
  input: {
    clientId: unknown;
    filename: unknown;
    mimeType: unknown;
    bytes: Uint8Array;
  },
  storage: AttachmentStorage,
): Promise<{ ok: true; attachment: AttachmentItem }> {
  await assertActiveActor(db, actor);
  const clientId = normalizeClientId(input.clientId);
  const validated = validateAttachmentUpload({
    name: input.filename,
    mimeType: input.mimeType,
    bytes: input.bytes,
  });
  if (!validated.ok) {
    throw new AttachmentServiceError(validated.status, validated.code, validated.message);
  }

  const rate = await consumeRateLimit(db, {
    ...ATTACHMENT_UPLOAD_RATE_LIMIT,
    scope: ATTACHMENT_UPLOAD_RATE_LIMIT_SCOPE,
    identifier: actor.userId,
  });
  if (!rate.allowed) {
    throw new AttachmentServiceError(
      429,
      "RATE_LIMITED",
      "Too many uploads in a short time. Try again later.",
    );
  }

  const storageKey = generateAttachmentStorageKey();

  // Step 1: persist durable PENDING intent under the root Client lock before
  // any external object I/O. The parent must exist and not be in Trash. The
  // lease marks this upload as actively in flight so abandoned-upload cleanup
  // cannot remove it before the lease expires.
  const pending = (await db.$transaction(async (tx: AttachmentsDb) => {
    const locked = await lockClientRow(tx, clientId);
    if (!locked) throw notFound();
    const client = (await tx.client.findUnique({
      where: { id: clientId },
      select: { id: true, deletedAt: true },
    })) as { id: string; deletedAt: Date | null } | null;
    if (!client || client.deletedAt !== null) throw notFound();
    return tx.attachment.create({
      data: {
        storageKey,
        name: validated.name,
        mimeType: validated.mimeType,
        sizeBytes: validated.sizeBytes,
        clientId,
        uploadedById: actor.userId,
        storageState: "PENDING",
        uploadLeaseExpiresAt: new Date(Date.now() + ATTACHMENT_UPLOAD_LEASE_MS),
      },
      select: { id: true, version: true },
    });
  })) as { id: string; version: number };

  // Step 2: write the private object outside the database transaction.
  try {
    await storage.put(storageKey, input.bytes, { contentType: validated.mimeType });
  } catch {
    const cleanup = await cleanupOwnPendingUpload(
      db,
      { attachmentId: pending.id, storageKey, clientId },
      storage,
    );
    if (cleanup.status === "ready" && cleanup.attachment) {
      return { ok: true, attachment: cleanup.attachment };
    }
    const cleanedUpSafely =
      cleanup.status === "cleaned" || cleanup.status === "not_pending";
    throw new AttachmentServiceError(
      503,
      "UPLOAD_FAILED",
      cleanedUpSafely
        ? "The file could not be stored. Please try again."
        : "The file could not be stored or cleaned up safely. Please contact an administrator.",
    );
  }

  // Step 3: finalize READY under the root Client lock only while the parent is
  // still visible and the row is still the same PENDING upload.
  try {
    const finalized = (await db.$transaction(async (tx: AttachmentsDb) => {
      const locked = await lockClientRow(tx, clientId);
      if (!locked) throw notFound();
      const client = (await tx.client.findUnique({
        where: { id: clientId },
        select: { id: true, deletedAt: true },
      })) as { id: string; deletedAt: Date | null } | null;
      if (!client || client.deletedAt !== null) {
        throw new AttachmentServiceError(409, "PARENT_DELETED", "The parent client is no longer available.");
      }
      const updated = await tx.attachment.updateMany({
        where: {
          id: pending.id,
          storageState: "PENDING",
          deletedAt: null,
          version: pending.version,
        },
        data: {
          storageState: "READY",
          uploadLeaseExpiresAt: null,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new AttachmentServiceError(
          409,
          "UPLOAD_FAILED",
          "The upload could not be finalized. Please try again.",
        );
      }
      await writeAudit(tx, {
        actorId: actor.userId,
        entityId: pending.id,
        action: "attachment.uploaded",
        metadata: {
          clientId,
          mimeType: validated.mimeType,
          sizeBytes: validated.sizeBytes,
        },
      });
      return tx.attachment.findUnique({
        where: { id: pending.id },
        select: attachmentItemSelect,
      });
    })) as AttachmentItemRow | null;

    if (!finalized) {
      throw new AttachmentServiceError(
        409,
        "UPLOAD_FAILED",
        "The upload could not be finalized. Please try again.",
      );
    }
    return { ok: true, attachment: toAttachmentItem(finalized) };
  } catch (error) {
    // The finalize transaction may have committed READY even though the
    // response/transaction outcome appeared to fail. Re-check durable state
    // under the Client lock; a READY row must keep its object and is returned
    // as a recovered success instead of being deleted by cleanup.
    const cleanup = await cleanupOwnPendingUpload(
      db,
      { attachmentId: pending.id, storageKey, clientId },
      storage,
    );
    if (cleanup.status === "ready" && cleanup.attachment) {
      return { ok: true, attachment: cleanup.attachment };
    }
    if (cleanup.status === "storage_failed" || cleanup.status === "ready") {
      throw new AttachmentServiceError(
        503,
        "UPLOAD_FAILED",
        "The upload was interrupted and could not be cleaned up safely. Please contact an administrator.",
      );
    }
    throw error;
  }
}

/**
 * Controlled cleanup for an abandoned PENDING upload intent left behind by an
 * interrupted request/process. Authenticated admins can retry it once the
 * upload lease has expired; an unexpired lease means an upload may still be in
 * flight and cleanup fails closed with `409 UPLOAD_IN_PROGRESS`. The object is
 * deleted (idempotently) before metadata, and R2 failures keep the durable
 * PENDING row for retry with `503 ATTACHMENT_CLEANUP_RETRY`.
 */
export async function recoverPendingAttachment(
  db: AttachmentsDb,
  actor: AttachmentActor,
  input: { attachmentId: unknown },
  storage: AttachmentStorage,
  options: { now?: Date } = {},
): Promise<AttachmentRecoveryResponse> {
  await assertActiveActor(db, actor);
  if (typeof input.attachmentId !== "string") throw notFound();
  const attachmentId = input.attachmentId.trim();
  if (!attachmentId || attachmentId.length > 191) throw notFound();

  const initial = (await db.attachment.findUnique({
    where: { id: attachmentId },
    select: { id: true, clientId: true },
  })) as { id: string; clientId: string } | null;
  if (!initial) throw notFound();

  const now = options.now ?? new Date();
  const outcome = (await db.$transaction(async (tx: AttachmentsDb) => {
    const locked = await lockClientRow(tx, initial.clientId);
    if (!locked) return { kind: "missing" as const };
    const row = (await tx.attachment.findUnique({
      where: { id: attachmentId },
      select: {
        id: true,
        clientId: true,
        storageKey: true,
        storageState: true,
        uploadLeaseExpiresAt: true,
      },
    })) as {
      id: string;
      clientId: string;
      storageKey: string;
      storageState: string;
      uploadLeaseExpiresAt: Date | string | null;
    } | null;
    if (!row) return { kind: "missing" as const };
    if (row.storageState !== "PENDING") {
      return { kind: "not_pending" as const, state: row.storageState };
    }
    const lease = row.uploadLeaseExpiresAt ? new Date(row.uploadLeaseExpiresAt) : null;
    if (lease && Number.isFinite(lease.getTime()) && lease.getTime() > now.getTime()) {
      return { kind: "active" as const };
    }
    try {
      await storage.delete(row.storageKey);
    } catch {
      return { kind: "storage_failed" as const };
    }
    const deleted = await tx.attachment.deleteMany({
      where: { id: row.id, storageState: "PENDING" },
    });
    if (deleted.count !== 1) {
      return { kind: "not_pending" as const, state: row.storageState };
    }
    await writeAudit(tx, {
      actorId: actor.userId,
      entityId: row.id,
      action: "attachment.pending_cleaned",
      metadata: { clientId: row.clientId },
    });
    return { kind: "cleaned" as const };
  })) as
    | { kind: "missing" }
    | { kind: "not_pending"; state: string }
    | { kind: "active" }
    | { kind: "storage_failed" }
    | { kind: "cleaned" };

  if (outcome.kind === "missing") throw notFound();
  if (outcome.kind === "active") {
    throw new AttachmentServiceError(
      409,
      "UPLOAD_IN_PROGRESS",
      "This upload is still in progress and cannot be cleaned up yet.",
    );
  }
  if (outcome.kind === "not_pending") {
    throw new AttachmentServiceError(
      409,
      "ATTACHMENT_NOT_PENDING",
      "Only an unfinished pending upload can be cleaned up.",
    );
  }
  if (outcome.kind === "storage_failed") {
    throw new AttachmentServiceError(
      503,
      "ATTACHMENT_CLEANUP_RETRY",
      "The unfinished upload could not be cleaned up yet. Its pending record remains; retry cleanup to finish.",
      { retryable: true },
    );
  }
  return { ok: true, attachmentId, cleaned: true };
}

export async function downloadAttachment(
  db: AttachmentsDb,
  actor: AttachmentActor,
  input: { attachmentId: unknown },
  storage: AttachmentStorage,
): Promise<AttachmentDownload> {
  await assertActiveActor(db, actor);
  if (typeof input.attachmentId !== "string") throw notFound();
  const attachmentId = input.attachmentId.trim();
  if (!attachmentId || attachmentId.length > 191) throw notFound();

  const row = (await db.attachment.findUnique({
    where: { id: attachmentId },
    select: {
      id: true,
      clientId: true,
      storageKey: true,
      name: true,
      mimeType: true,
      sizeBytes: true,
      deletedAt: true,
      storageState: true,
      client: { select: { deletedAt: true } },
    },
  })) as {
    id: string;
    clientId: string;
    storageKey: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    deletedAt: Date | null;
    storageState: string;
    client: { deletedAt: Date | null } | null;
  } | null;

  // Missing, soft-deleted, not-yet-finalized, purge-pending and
  // parent-masked attachments all produce the same generic 404 so callers
  // cannot enumerate objects or infer hidden record state.
  if (
    !row ||
    row.deletedAt !== null ||
    row.storageState !== "READY" ||
    !row.client ||
    row.client.deletedAt !== null
  ) {
    throw notFound();
  }

  const contentType = normalizeAttachmentMimeType(row.mimeType);
  if (!contentType) {
    throw notFound();
  }

  let object: Awaited<ReturnType<AttachmentStorage["get"]>>;
  try {
    object = await storage.get(row.storageKey);
  } catch {
    throw new AttachmentServiceError(
      503,
      "STORAGE_UNAVAILABLE",
      "The stored file is temporarily unavailable.",
    );
  }
  if (!object) throw notFound();

  const filenameCheck = validateAttachmentFilename(row.name);
  const filename = filenameCheck.ok ? filenameCheck.name : "attachment";

  await writeAudit(db, {
    actorId: actor.userId,
    entityId: row.id,
    action: "attachment.downloaded",
    metadata: {
      clientId: row.clientId,
      mimeType: row.mimeType,
      sizeBytes: Number(row.sizeBytes),
    },
  });

  return {
    contentType,
    filename,
    contentDisposition: buildContentDisposition(filename),
    stream: object.stream,
    sizeBytes: object.size ?? Number(row.sizeBytes),
  };
}
