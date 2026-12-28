import type { AuthDb } from "@/server/auth/session";
import { PASSWORD_MAX_LENGTH } from "@/server/auth/constants";
import { verifyPassword } from "@/server/auth/password";
import { consumeRateLimit } from "@/server/auth/rate-limit";
import { PermissionError } from "@/server/permissions";
import {
  ATTACHMENT_PERMANENT_DELETE_WARNING,
  CLIENT_ATTACHMENT_PERMANENT_DELETE_WARNING,
  CONTACT_CALL_DEPENDENCY_WARNING,
  DEFAULT_TRASH_PAGE_SIZE,
  EXPIRED_RESTORE_WARNING,
  MAX_TRASH_PAGE_SIZE,
  PARENT_DELETED_RESTORE_WARNING,
  PERMANENT_DELETE_RATE_LIMIT,
  PERMANENT_DELETE_RATE_LIMIT_SCOPE,
  PERMANENT_DELETE_WARNING,
  PURGE_PENDING_RESTORE_WARNING,
  isWithinTrashRetention,
  permanentDeleteConfirmationFor,
  resolveTrashTimeZone,
  trashRestorableUntil,
  type ListTrashQuery,
  type PermanentDeleteInput,
  type TrashEntityType,
  type TrashTargetInput,
} from "@/lib/validation/trash";
import { getGeneral } from "@/server/services/workspace/general";
import type { AttachmentStorage } from "@/server/storage/r2";

// Runtime (Cloudflare) and Node runner Prisma clients share the schema but
// have nominally different generated types. Services accept both, just like
// the auth and client service boundaries.
export type TrashDb = AuthDb;

export type TrashActor = { userId: string };

export class TrashServiceError extends Error {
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
    this.name = "TrashServiceError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type DeletedBySummary = { id: string; name: string } | null;

export type TrashRestoreBlockedReason =
  | "EXPIRED"
  | "PARENT_DELETED"
  | "PURGE_PENDING"
  | null;

export type TrashPermanentBlockedReason = "CLIENT_HAS_ATTACHMENTS" | "DEPENDENT_CALL_LOGS" | null;

export type TrashListItem = {
  entityType: TrashEntityType;
  id: string;
  label: string;
  deletedAt: string;
  deletedBy: DeletedBySummary;
  version: number;
  restorableUntil: string;
  expired: boolean;
  withinRetentionWindow: boolean;
  parentDeleted: boolean;
  restorable: boolean;
  restoreBlockedReason: TrashRestoreBlockedReason;
  restoreWarning: string | null;
  permanentDeletion: {
    eligible: boolean;
    blockedReason: TrashPermanentBlockedReason;
    warning: string;
    confirmation: string;
  };
};

export type TrashListResponse = {
  items: TrashListItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  /** Signed-in user's selected IANA timezone for display formatting. */
  timezone: string;
};

export type TrashMutationResponse = {
  ok: true;
  entityType: TrashEntityType;
  entityId: string;
  deletedAt?: string;
  version?: number;
  counts?: Record<string, number>;
};

type ClientRow = {
  id: string;
  clientCode: string;
  brandName: string;
  deletedAt: Date | null;
  deletedById: string | null;
  version: number;
  primaryContactId: string | null;
  lastContactedAt: Date | null;
};

type ContactRow = {
  id: string;
  clientId: string;
  name: string;
  deletedAt: Date | null;
  deletedById: string | null;
  version: number;
};

type CallLogRow = {
  id: string;
  clientId: string;
  contactId: string;
  calledAt: Date;
  outcome: string;
  deletedAt: Date | null;
  deletedById: string | null;
  version: number;
};

type CommentRow = {
  id: string;
  callLogId: string;
  deletedAt: Date | null;
  deletedById: string | null;
  version: number;
};

type AttachmentRow = {
  id: string;
  storageKey: string;
  clientId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  deletedAt: Date | null;
  deletedById: string | null;
  version: number;
  storageState: string;
};

type DeletedRow = { deletedAt: Date | null; version: number };

function notFound(message = "Record not found."): TrashServiceError {
  return new TrashServiceError(404, "NOT_FOUND", message);
}

function staleError(currentVersion?: number): TrashServiceError {
  return new TrashServiceError(
    409,
    "STALE_VERSION",
    "This record was changed by someone else. Reload and try again.",
    currentVersion === undefined ? undefined : { currentVersion },
  );
}

function notDeletedError(): TrashServiceError {
  return new TrashServiceError(
    409,
    "NOT_DELETED",
    "Only records currently in Trash can be restored or permanently deleted.",
  );
}

function alreadyDeletedError(currentVersion: number): TrashServiceError {
  return new TrashServiceError(
    409,
    "ALREADY_DELETED",
    "This record is already in Trash.",
    { currentVersion },
  );
}

function ensureDeletedAndFresh(row: DeletedRow, expectedVersion: number, now: Date, days: number): Date {
  if (!row.deletedAt) throw notDeletedError();
  if (row.version !== expectedVersion) throw staleError(row.version);
  if (!isWithinTrashRetention(row.deletedAt, now, days)) {
    throw new TrashServiceError(
      410,
      "RESTORE_EXPIRED",
      EXPIRED_RESTORE_WARNING,
      {
        deletedAt: row.deletedAt.toISOString(),
        restorableUntil: trashRestorableUntil(row.deletedAt, days).toISOString(),
      },
    );
  }
  return row.deletedAt;
}

function parentDeletedError(parentType: string, parentId: string): TrashServiceError {
  return new TrashServiceError(409, "PARENT_DELETED", PARENT_DELETED_RESTORE_WARNING, {
    parentType,
    parentId,
  });
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function dateValue(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

async function writeAudit(
  db: TrashDb,
  input: {
    actorId: string;
    entityType: string;
    entityId: string;
    action: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  await db.activityLog.create({
    data: {
      actorId: input.actorId,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      metadata: input.metadata,
    },
  });
}

async function assertActiveActor(
  db: TrashDb,
  actor: TrashActor,
): Promise<{ timezone: string }> {
  const user = (await db.user.findUnique({
    where: { id: actor.userId },
    select: { state: true, role: true, timezone: true },
  })) as { state: string; role: string; timezone: string | null } | null;
  if (!user) throw new PermissionError("Authentication required.", 401);
  if (user.state !== "ACTIVE" || user.role !== "ADMIN") {
    throw new PermissionError("Access denied.", 403);
  }
  return { timezone: resolveTrashTimeZone(user.timezone) };
}

/**
 * Resolves the immutable root Client relation before the transaction so the
 * transaction can lock the parent Client row first, matching the lock order
 * used by client and call services.
 */
async function resolveRootClientId(
  db: TrashDb,
  input: { entityType: TrashEntityType; entityId: string },
): Promise<string> {
  let clientId: string | null = null;
  switch (input.entityType) {
    case "Client":
      return input.entityId;
    case "Contact": {
      const row = (await db.contact.findUnique({
        where: { id: input.entityId },
        select: { clientId: true },
      })) as { clientId: string } | null;
      clientId = row?.clientId ?? null;
      break;
    }
    case "CallLog": {
      const row = (await db.callLog.findUnique({
        where: { id: input.entityId },
        select: { clientId: true },
      })) as { clientId: string } | null;
      clientId = row?.clientId ?? null;
      break;
    }
    case "Comment": {
      const row = (await db.comment.findUnique({
        where: { id: input.entityId },
        select: { callLog: { select: { clientId: true } } },
      })) as { callLog: { clientId: string } } | null;
      clientId = row?.callLog.clientId ?? null;
      break;
    }
    case "Attachment": {
      const row = (await db.attachment.findUnique({
        where: { id: input.entityId },
        select: { clientId: true },
      })) as { clientId: string } | null;
      clientId = row?.clientId ?? null;
      break;
    }
  }
  if (!clientId) throw notFound();
  return clientId;
}

async function lockClientRow(tx: TrashDb, clientId: string): Promise<void> {
  const rows = await tx.$queryRaw`
    SELECT id FROM Client WHERE id = ${clientId} FOR UPDATE
  `;
  if (!Array.isArray(rows) || rows.length === 0) throw notFound();
}

async function ensurePrimaryContact(
  tx: TrashDb,
  clientId: string,
  actorId: string,
  reason: string,
): Promise<{ primaryContactId: string | null; changed: boolean }> {
  const client = (await tx.client.findUnique({
    where: { id: clientId },
    select: { id: true, primaryContactId: true },
  })) as { id: string; primaryContactId: string | null } | null;
  if (!client) return { primaryContactId: null, changed: false };

  let nextPrimaryId = client.primaryContactId;
  if (nextPrimaryId) {
    const current = (await tx.contact.findUnique({
      where: { id: nextPrimaryId },
      select: { id: true, clientId: true, deletedAt: true },
    })) as { id: string; clientId: string; deletedAt: Date | null } | null;
    if (!current || current.clientId !== clientId || current.deletedAt !== null) {
      nextPrimaryId = null;
    }
  }
  if (!nextPrimaryId) {
    const candidate = (await tx.contact.findFirst({
      where: { clientId, deletedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    })) as { id: string } | null;
    nextPrimaryId = candidate?.id ?? null;
  }

  if (nextPrimaryId === client.primaryContactId) {
    return { primaryContactId: nextPrimaryId, changed: false };
  }
  await tx.client.update({
    where: { id: clientId },
    data: {
      primaryContactId: nextPrimaryId,
      updatedById: actorId,
      version: { increment: 1 },
    },
  });
  await writeAudit(tx, {
    actorId,
    entityType: "Client",
    entityId: clientId,
    action: "client.primary_contact_changed",
    metadata: { primaryContactId: nextPrimaryId, reason },
  });
  return { primaryContactId: nextPrimaryId, changed: true };
}

async function recalculateLastContactedAt(
  tx: TrashDb,
  clientId: string,
  actorId: string,
  reason: string,
): Promise<{ lastContactedAt: Date | null; changed: boolean }> {
  const client = (await tx.client.findUnique({
    where: { id: clientId },
    select: { id: true, lastContactedAt: true },
  })) as { id: string; lastContactedAt: Date | null } | null;
  if (!client) return { lastContactedAt: null, changed: false };

  const latest = (await tx.callLog.findFirst({
    where: { clientId, deletedAt: null },
    orderBy: [{ calledAt: "desc" }, { id: "desc" }],
    select: { calledAt: true },
  })) as { calledAt: Date } | null;
  const nextValue = latest?.calledAt ?? null;
  const currentValue = client.lastContactedAt;
  const currentTime = currentValue ? dateValue(currentValue).getTime() : null;
  const nextTime = nextValue ? dateValue(nextValue).getTime() : null;
  if (currentTime === nextTime) {
    return { lastContactedAt: nextValue, changed: false };
  }
  await tx.client.update({
    where: { id: clientId },
    data: {
      lastContactedAt: nextValue,
      updatedById: actorId,
      version: { increment: 1 },
    },
  });
  await writeAudit(tx, {
    actorId,
    entityType: "Client",
    entityId: clientId,
    action: "client.last_contacted_changed",
    metadata: { lastContactedAt: toIso(nextValue), reason },
  });
  return { lastContactedAt: nextValue, changed: true };
}

export async function listTrash(
  db: TrashDb,
  actor: TrashActor,
  query: ListTrashQuery,
  options: { now?: Date } = {},
): Promise<TrashListResponse> {
  const { trashRetentionDays: days } = await getGeneral(db as never);
  const actorInfo = await assertActiveActor(db, actor);
  const now = options.now ?? new Date();
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(
    Math.max(1, query.pageSize ?? DEFAULT_TRASH_PAGE_SIZE),
    MAX_TRASH_PAGE_SIZE,
  );
  const offset = (page - 1) * pageSize;
  const type = query.type ?? null;

  const totalRows = (await db.$queryRaw`
    SELECT COUNT(*) AS total
    FROM (
      SELECT id, 'Client' AS entityType, deletedAt FROM \`Client\` WHERE deletedAt IS NOT NULL
      UNION ALL
      SELECT id, 'Contact' AS entityType, deletedAt FROM \`Contact\` WHERE deletedAt IS NOT NULL
      UNION ALL
      SELECT id, 'CallLog' AS entityType, deletedAt FROM \`CallLog\` WHERE deletedAt IS NOT NULL
      UNION ALL
      SELECT id, 'Comment' AS entityType, deletedAt FROM \`Comment\` WHERE deletedAt IS NOT NULL
      UNION ALL
      SELECT id, 'Attachment' AS entityType, deletedAt FROM \`Attachment\` WHERE deletedAt IS NOT NULL
    ) AS t
    WHERE (${type} IS NULL OR t.entityType = ${type})
  `) as Array<{ total: number | bigint | string }>;
  const total = Number(totalRows[0]?.total ?? 0);

  const rawRows = (await db.$queryRaw`
    SELECT t.id, t.entityType
    FROM (
      SELECT id, 'Client' AS entityType, deletedAt FROM \`Client\` WHERE deletedAt IS NOT NULL
      UNION ALL
      SELECT id, 'Contact' AS entityType, deletedAt FROM \`Contact\` WHERE deletedAt IS NOT NULL
      UNION ALL
      SELECT id, 'CallLog' AS entityType, deletedAt FROM \`CallLog\` WHERE deletedAt IS NOT NULL
      UNION ALL
      SELECT id, 'Comment' AS entityType, deletedAt FROM \`Comment\` WHERE deletedAt IS NOT NULL
      UNION ALL
      SELECT id, 'Attachment' AS entityType, deletedAt FROM \`Attachment\` WHERE deletedAt IS NOT NULL
    ) AS t
    WHERE (${type} IS NULL OR t.entityType = ${type})
    ORDER BY t.deletedAt DESC, t.entityType ASC, t.id ASC
    LIMIT ${pageSize} OFFSET ${offset}
  `) as Array<{ id: string; entityType: TrashEntityType }>;

  const idsByType: Record<TrashEntityType, string[]> = {
    Client: [],
    Contact: [],
    CallLog: [],
    Comment: [],
    Attachment: [],
  };
  for (const row of rawRows) {
    if (idsByType[row.entityType]) idsByType[row.entityType].push(row.id);
  }

  type ClientListRow = {
    id: string;
    clientCode: string;
    brandName: string;
    deletedAt: Date | string;
    deletedBy: DeletedBySummary;
    version: number;
  };
  type ContactListRow = {
    id: string;
    clientId: string;
    name: string;
    deletedAt: Date | string;
    deletedBy: DeletedBySummary;
    version: number;
    client: { deletedAt: Date | string | null };
  };
  type CallLogListRow = {
    id: string;
    clientId: string;
    contactId: string;
    calledAt: Date | string;
    outcome: string;
    deletedAt: Date | string;
    deletedBy: DeletedBySummary;
    version: number;
    client: { deletedAt: Date | string | null };
    contact: { deletedAt: Date | string | null } | null;
  };
  type CommentListRow = {
    id: string;
    callLogId: string;
    deletedAt: Date | string;
    deletedBy: DeletedBySummary;
    version: number;
    callLog: {
      deletedAt: Date | string | null;
      client: { deletedAt: Date | string | null };
    };
  };
  type AttachmentListRow = {
    id: string;
    clientId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    storageState: string;
    deletedAt: Date | string;
    deletedBy: DeletedBySummary;
    version: number;
    client: { deletedAt: Date | string | null };
  };

  const deletedBySelect = { select: { id: true, name: true } } as const;

  const [clientRows, contactRows, callLogRows, commentRows, attachmentRows] =
    await Promise.all([
      idsByType.Client.length > 0
        ? (db.client.findMany({
            where: { id: { in: idsByType.Client }, deletedAt: { not: null } },
            select: {
              id: true,
              clientCode: true,
              brandName: true,
              deletedAt: true,
              version: true,
              deletedBy: deletedBySelect,
            },
          }) as Promise<ClientListRow[]>)
        : Promise.resolve([] as ClientListRow[]),
      idsByType.Contact.length > 0
        ? (db.contact.findMany({
            where: { id: { in: idsByType.Contact }, deletedAt: { not: null } },
            select: {
              id: true,
              clientId: true,
              name: true,
              deletedAt: true,
              version: true,
              deletedBy: deletedBySelect,
              client: { select: { deletedAt: true } },
            },
          }) as Promise<ContactListRow[]>)
        : Promise.resolve([] as ContactListRow[]),
      idsByType.CallLog.length > 0
        ? (db.callLog.findMany({
            where: { id: { in: idsByType.CallLog }, deletedAt: { not: null } },
            select: {
              id: true,
              clientId: true,
              contactId: true,
              calledAt: true,
              outcome: true,
              deletedAt: true,
              version: true,
              deletedBy: deletedBySelect,
              client: { select: { deletedAt: true } },
              contact: { select: { deletedAt: true } },
            },
          }) as Promise<CallLogListRow[]>)
        : Promise.resolve([] as CallLogListRow[]),
      idsByType.Comment.length > 0
        ? (db.comment.findMany({
            where: { id: { in: idsByType.Comment }, deletedAt: { not: null } },
            select: {
              id: true,
              callLogId: true,
              deletedAt: true,
              version: true,
              deletedBy: deletedBySelect,
              callLog: {
                select: {
                  deletedAt: true,
                  client: { select: { deletedAt: true } },
                },
              },
            },
          }) as Promise<CommentListRow[]>)
        : Promise.resolve([] as CommentListRow[]),
      idsByType.Attachment.length > 0
        ? (db.attachment.findMany({
            where: { id: { in: idsByType.Attachment }, deletedAt: { not: null } },
            select: {
              id: true,
              clientId: true,
              name: true,
              mimeType: true,
              sizeBytes: true,
              storageState: true,
              deletedAt: true,
              version: true,
              deletedBy: deletedBySelect,
              client: { select: { deletedAt: true } },
            },
          }) as Promise<AttachmentListRow[]>)
        : Promise.resolve([] as AttachmentListRow[]),
    ]);

  const clientAttachmentCounts = new Map<string, number>();
  if (idsByType.Client.length > 0) {
    const rows = (await db.attachment.groupBy({
      by: ["clientId"],
      where: { clientId: { in: idsByType.Client } },
      _count: { _all: true },
    })) as Array<{ clientId: string; _count: { _all: number } }>;
    for (const row of rows) {
      clientAttachmentCounts.set(row.clientId, Number(row._count?._all ?? 0));
    }
  }
  const contactCallCounts = new Map<string, number>();
  if (idsByType.Contact.length > 0) {
    const rows = (await db.callLog.groupBy({
      by: ["contactId"],
      where: { contactId: { in: idsByType.Contact } },
      _count: { _all: true },
    })) as Array<{ contactId: string; _count: { _all: number } }>;
    for (const row of rows) {
      contactCallCounts.set(row.contactId, Number(row._count?._all ?? 0));
    }
  }

  const itemsByKey = new Map<string, TrashListItem>();

  const makeItem = (input: {
    entityType: TrashEntityType;
    id: string;
    label: string;
    deletedAt: Date | string;
    deletedBy: DeletedBySummary;
    version: number;
    parentDeleted: boolean;
    purgePending?: boolean;
    permanentBlockedReason: TrashPermanentBlockedReason;
  }): TrashListItem => {
    const deletedAt = dateValue(input.deletedAt);
    const within = isWithinTrashRetention(deletedAt, now, days);
    const parentDeleted = input.parentDeleted;
    const restoreBlockedReason: TrashRestoreBlockedReason = !within
      ? "EXPIRED"
      : input.purgePending
        ? "PURGE_PENDING"
        : parentDeleted
          ? "PARENT_DELETED"
          : null;
    const permanentWarning =
      input.entityType === "Attachment"
        ? ATTACHMENT_PERMANENT_DELETE_WARNING
        : input.permanentBlockedReason === "CLIENT_HAS_ATTACHMENTS"
          ? CLIENT_ATTACHMENT_PERMANENT_DELETE_WARNING
          : input.permanentBlockedReason === "DEPENDENT_CALL_LOGS"
            ? CONTACT_CALL_DEPENDENCY_WARNING
            : PERMANENT_DELETE_WARNING;
    return {
      entityType: input.entityType,
      id: input.id,
      label: input.label,
      deletedAt: deletedAt.toISOString(),
      deletedBy: input.deletedBy ?? null,
      version: Number(input.version),
      restorableUntil: trashRestorableUntil(deletedAt, days).toISOString(),
      expired: !within,
      withinRetentionWindow: within,
      parentDeleted,
      restorable: restoreBlockedReason === null,
      restoreBlockedReason,
      restoreWarning:
        restoreBlockedReason === "EXPIRED"
          ? EXPIRED_RESTORE_WARNING
          : restoreBlockedReason === "PARENT_DELETED"
            ? PARENT_DELETED_RESTORE_WARNING
            : restoreBlockedReason === "PURGE_PENDING"
              ? PURGE_PENDING_RESTORE_WARNING
              : null,
      permanentDeletion: {
        eligible: input.permanentBlockedReason === null,
        blockedReason: input.permanentBlockedReason,
        warning: permanentWarning,
        confirmation: permanentDeleteConfirmationFor(input.entityType, input.id),
      },
    };
  };

  for (const row of clientRows) {
    const attachmentCount = clientAttachmentCounts.get(row.id) ?? 0;
    itemsByKey.set(
      `Client:${row.id}`,
      makeItem({
        entityType: "Client",
        id: row.id,
        label: `${row.clientCode} · ${row.brandName}`,
        deletedAt: row.deletedAt,
        deletedBy: row.deletedBy ?? null,
        version: row.version,
        parentDeleted: false,
        permanentBlockedReason:
          attachmentCount > 0 ? "CLIENT_HAS_ATTACHMENTS" : null,
      }),
    );
  }
  for (const row of contactRows) {
    const callCount = contactCallCounts.get(row.id) ?? 0;
    itemsByKey.set(
      `Contact:${row.id}`,
      makeItem({
        entityType: "Contact",
        id: row.id,
        label: row.name,
        deletedAt: row.deletedAt,
        deletedBy: row.deletedBy ?? null,
        version: row.version,
        parentDeleted: Boolean(row.client?.deletedAt),
        permanentBlockedReason: callCount > 0 ? "DEPENDENT_CALL_LOGS" : null,
      }),
    );
  }
  for (const row of callLogRows) {
    const calledAt = dateValue(row.calledAt);
    itemsByKey.set(
      `CallLog:${row.id}`,
      makeItem({
        entityType: "CallLog",
        id: row.id,
        label: `Call log · ${row.outcome} · ${calledAt.toISOString().slice(0, 10)}`,
        deletedAt: row.deletedAt,
        deletedBy: row.deletedBy ?? null,
        version: row.version,
        parentDeleted:
          Boolean(row.client?.deletedAt) ||
          !row.contact ||
          Boolean(row.contact.deletedAt),
        permanentBlockedReason: null,
      }),
    );
  }
  for (const row of commentRows) {
    itemsByKey.set(
      `Comment:${row.id}`,
      makeItem({
        entityType: "Comment",
        id: row.id,
        label: "Comment on call log",
        deletedAt: row.deletedAt,
        deletedBy: row.deletedBy ?? null,
        version: row.version,
        parentDeleted:
          Boolean(row.callLog?.deletedAt) ||
          Boolean(row.callLog?.client?.deletedAt),
        permanentBlockedReason: null,
      }),
    );
  }
  for (const row of attachmentRows) {
    itemsByKey.set(
      `Attachment:${row.id}`,
      makeItem({
        entityType: "Attachment",
        id: row.id,
        label: row.name,
        deletedAt: row.deletedAt,
        deletedBy: row.deletedBy ?? null,
        version: row.version,
        parentDeleted: Boolean(row.client?.deletedAt),
        purgePending: row.storageState === "PURGE_PENDING",
        permanentBlockedReason: null,
      }),
    );
  }

  const items: TrashListItem[] = [];
  for (const raw of rawRows) {
    const item = itemsByKey.get(`${raw.entityType}:${raw.id}`);
    if (item) items.push(item);
  }

  return {
    items,
    page,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
    timezone: actorInfo.timezone,
  };
}

export async function softDeleteRecord(
  db: TrashDb,
  actor: TrashActor,
  input: TrashTargetInput,
  options: { now?: Date } = {},
): Promise<TrashMutationResponse> {
  await assertActiveActor(db, actor);
  const now = options.now ?? new Date();
  const rootClientId = await resolveRootClientId(db, input);
  let newVersion = 0;

  await db.$transaction(async (tx: TrashDb) => {
    await lockClientRow(tx, rootClientId);
    switch (input.entityType) {
      case "Client": {
        const row = (await tx.client.findUnique({
          where: { id: input.entityId },
        })) as ClientRow | null;
        if (!row) throw notFound();
        if (row.deletedAt) throw alreadyDeletedError(Number(row.version));
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        const updated = await tx.client.updateMany({
          where: { id: row.id, deletedAt: null, version: input.expectedVersion },
          data: {
            deletedAt: now,
            deletedById: actor.userId,
            updatedById: actor.userId,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Client",
          entityId: row.id,
          action: "client.deleted",
          metadata: { clientCode: row.clientCode, source: "trash" },
        });
        return;
      }
      case "Contact": {
        const row = (await tx.contact.findUnique({
          where: { id: input.entityId },
        })) as ContactRow | null;
        if (!row) throw notFound();
        if (row.deletedAt) throw alreadyDeletedError(Number(row.version));
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        const clientBefore = (await tx.client.findUnique({
          where: { id: row.clientId },
          select: { primaryContactId: true },
        })) as { primaryContactId: string | null } | null;
        const wasPrimary = clientBefore?.primaryContactId === row.id;
        const updated = await tx.contact.updateMany({
          where: { id: row.id, deletedAt: null, version: input.expectedVersion },
          data: {
            deletedAt: now,
            deletedById: actor.userId,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await ensurePrimaryContact(tx, row.clientId, actor.userId, "contact_deleted");
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Contact",
          entityId: row.id,
          action: "contact.deleted",
          metadata: { clientId: row.clientId, wasPrimary, source: "trash" },
        });
        return;
      }
      case "CallLog": {
        const row = (await tx.callLog.findUnique({
          where: { id: input.entityId },
        })) as CallLogRow | null;
        if (!row) throw notFound();
        if (row.deletedAt) throw alreadyDeletedError(Number(row.version));
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        const updated = await tx.callLog.updateMany({
          where: { id: row.id, deletedAt: null, version: input.expectedVersion },
          data: {
            deletedAt: now,
            deletedById: actor.userId,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await recalculateLastContactedAt(tx, row.clientId, actor.userId, "call_deleted");
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "CallLog",
          entityId: row.id,
          action: "call_log.deleted",
          metadata: {
            clientId: row.clientId,
            contactId: row.contactId,
            source: "trash",
          },
        });
        return;
      }
      case "Comment": {
        const row = (await tx.comment.findUnique({
          where: { id: input.entityId },
        })) as CommentRow | null;
        if (!row) throw notFound();
        if (row.deletedAt) throw alreadyDeletedError(Number(row.version));
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        const updated = await tx.comment.updateMany({
          where: { id: row.id, deletedAt: null, version: input.expectedVersion },
          data: {
            deletedAt: now,
            deletedById: actor.userId,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Comment",
          entityId: row.id,
          action: "comment.deleted",
          metadata: { callLogId: row.callLogId, source: "trash" },
        });
        return;
      }
      case "Attachment": {
        const row = (await tx.attachment.findUnique({
          where: { id: input.entityId },
        })) as AttachmentRow | null;
        if (!row) throw notFound();
        if (row.deletedAt) throw alreadyDeletedError(Number(row.version));
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        if (row.storageState === "PURGE_PENDING") {
          throw new TrashServiceError(
            409,
            "PURGE_PENDING",
            "This attachment is awaiting permanent deletion and cannot be changed.",
          );
        }
        if (row.storageState === "PENDING") {
          throw new TrashServiceError(
            409,
            "ATTACHMENT_NOT_READY",
            "This attachment upload has not completed.",
          );
        }
        const updated = await tx.attachment.updateMany({
          where: { id: row.id, deletedAt: null, version: input.expectedVersion },
          data: {
            deletedAt: now,
            deletedById: actor.userId,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Attachment",
          entityId: row.id,
          action: "attachment.deleted",
          metadata: { clientId: row.clientId, source: "trash" },
        });
        return;
      }
    }
  });

  return {
    ok: true,
    entityType: input.entityType,
    entityId: input.entityId,
    deletedAt: now.toISOString(),
    version: newVersion,
  };
}

export async function restoreRecord(
  db: TrashDb,
  actor: TrashActor,
  input: TrashTargetInput,
  options: { now?: Date } = {},
): Promise<TrashMutationResponse> {
  const { trashRetentionDays: days } = await getGeneral(db as never);
  await assertActiveActor(db, actor);
  const now = options.now ?? new Date();
  const rootClientId = await resolveRootClientId(db, input);
  let newVersion = 0;

  await db.$transaction(async (tx: TrashDb) => {
    await lockClientRow(tx, rootClientId);
    switch (input.entityType) {
      case "Client": {
        const row = (await tx.client.findUnique({
          where: { id: input.entityId },
        })) as ClientRow | null;
        if (!row) throw notFound();
        const deletedAt = ensureDeletedAndFresh(row, input.expectedVersion, now, days);
        const updated = await tx.client.updateMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
          data: {
            deletedAt: null,
            deletedById: null,
            updatedById: actor.userId,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        await ensurePrimaryContact(tx, row.id, actor.userId, "client_restored");
        await recalculateLastContactedAt(tx, row.id, actor.userId, "client_restored");
        const finalClient = (await tx.client.findUnique({
          where: { id: row.id },
          select: { version: true },
        })) as { version: number } | null;
        newVersion = Number(finalClient?.version ?? row.version + 1);
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Client",
          entityId: row.id,
          action: "client.restored",
          metadata: {
            clientCode: row.clientCode,
            source: "trash",
            deletedAt: deletedAt.toISOString(),
          },
        });
        return;
      }
      case "Contact": {
        const row = (await tx.contact.findUnique({
          where: { id: input.entityId },
        })) as ContactRow | null;
        if (!row) throw notFound();
        const deletedAt = ensureDeletedAndFresh(row, input.expectedVersion, now, days);
        const client = (await tx.client.findUnique({
          where: { id: row.clientId },
          select: { id: true, deletedAt: true },
        })) as { id: string; deletedAt: Date | null } | null;
        if (!client) throw notFound("Parent client not found.");
        if (client.deletedAt) throw parentDeletedError("Client", client.id);
        const updated = await tx.contact.updateMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
          data: {
            deletedAt: null,
            deletedById: null,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await ensurePrimaryContact(tx, row.clientId, actor.userId, "contact_restored");
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Contact",
          entityId: row.id,
          action: "contact.restored",
          metadata: {
            clientId: row.clientId,
            source: "trash",
            deletedAt: deletedAt.toISOString(),
          },
        });
        return;
      }
      case "CallLog": {
        const row = (await tx.callLog.findUnique({
          where: { id: input.entityId },
        })) as CallLogRow | null;
        if (!row) throw notFound();
        const deletedAt = ensureDeletedAndFresh(row, input.expectedVersion, now, days);
        const client = (await tx.client.findUnique({
          where: { id: row.clientId },
          select: { id: true, deletedAt: true },
        })) as { id: string; deletedAt: Date | null } | null;
        if (!client) throw notFound("Parent client not found.");
        if (client.deletedAt) throw parentDeletedError("Client", client.id);
        const contact = (await tx.contact.findUnique({
          where: { id: row.contactId },
          select: { id: true, clientId: true, deletedAt: true },
        })) as { id: string; clientId: string; deletedAt: Date | null } | null;
        if (!contact || contact.clientId !== row.clientId) {
          throw parentDeletedError("Contact", row.contactId);
        }
        if (contact.deletedAt) throw parentDeletedError("Contact", contact.id);
        const updated = await tx.callLog.updateMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
          data: {
            deletedAt: null,
            deletedById: null,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await recalculateLastContactedAt(tx, row.clientId, actor.userId, "call_restored");
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "CallLog",
          entityId: row.id,
          action: "call_log.restored",
          metadata: {
            clientId: row.clientId,
            contactId: row.contactId,
            source: "trash",
            deletedAt: deletedAt.toISOString(),
          },
        });
        return;
      }
      case "Comment": {
        const row = (await tx.comment.findUnique({
          where: { id: input.entityId },
        })) as CommentRow | null;
        if (!row) throw notFound();
        const deletedAt = ensureDeletedAndFresh(row, input.expectedVersion, now, days);
        const callLog = (await tx.callLog.findUnique({
          where: { id: row.callLogId },
          select: {
            id: true,
            clientId: true,
            deletedAt: true,
            client: { select: { deletedAt: true } },
          },
        })) as {
          id: string;
          clientId: string;
          deletedAt: Date | null;
          client: { deletedAt: Date | null };
        } | null;
        if (!callLog) throw notFound("Parent call log not found.");
        if (callLog.deletedAt) throw parentDeletedError("CallLog", callLog.id);
        if (callLog.client.deletedAt) {
          throw parentDeletedError("Client", callLog.clientId);
        }
        const updated = await tx.comment.updateMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
          data: {
            deletedAt: null,
            deletedById: null,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Comment",
          entityId: row.id,
          action: "comment.restored",
          metadata: {
            callLogId: row.callLogId,
            source: "trash",
            deletedAt: deletedAt.toISOString(),
          },
        });
        return;
      }
      case "Attachment": {
        const row = (await tx.attachment.findUnique({
          where: { id: input.entityId },
        })) as AttachmentRow | null;
        if (!row) throw notFound();
        if (row.storageState === "PURGE_PENDING") {
          throw new TrashServiceError(
            409,
            "PURGE_PENDING",
            "This attachment is awaiting permanent deletion and cannot be restored.",
          );
        }
        if (row.storageState === "PENDING") {
          throw new TrashServiceError(
            409,
            "ATTACHMENT_NOT_READY",
            "This attachment upload has not completed.",
          );
        }
        const deletedAt = ensureDeletedAndFresh(row, input.expectedVersion, now, days);
        const client = (await tx.client.findUnique({
          where: { id: row.clientId },
          select: { id: true, deletedAt: true },
        })) as { id: string; deletedAt: Date | null } | null;
        if (!client) throw notFound("Parent client not found.");
        if (client.deletedAt) throw parentDeletedError("Client", client.id);
        const updated = await tx.attachment.updateMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
          data: {
            deletedAt: null,
            deletedById: null,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw staleError();
        newVersion = Number(row.version) + 1;
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Attachment",
          entityId: row.id,
          action: "attachment.restored",
          metadata: {
            clientId: row.clientId,
            source: "trash",
            deletedAt: deletedAt.toISOString(),
          },
        });
        return;
      }
    }
  });

  return {
    ok: true,
    entityType: input.entityType,
    entityId: input.entityId,
    version: newVersion,
  };
}

async function lockAndVerifyActor(
  tx: TrashDb,
  actorId: string,
  verifiedPasswordHash: string,
  verifiedUserVersion: number,
): Promise<void> {
  const actorRows = await tx.$queryRaw`
    SELECT id FROM \`User\` WHERE id = ${actorId} FOR UPDATE
  `;
  if (!Array.isArray(actorRows) || actorRows.length === 0) {
    throw new TrashServiceError(403, "INVALID_PASSWORD", "Password verification failed.");
  }
  const currentActor = (await tx.user.findUnique({
    where: { id: actorId },
    select: { role: true, state: true, passwordHash: true, version: true },
  })) as {
    role: string;
    state: string;
    passwordHash: string | null;
    version: number;
  } | null;
  if (
    !currentActor ||
    currentActor.role !== "ADMIN" ||
    currentActor.state !== "ACTIVE" ||
    currentActor.passwordHash !== verifiedPasswordHash ||
    Number(currentActor.version) !== verifiedUserVersion
  ) {
    throw new TrashServiceError(403, "INVALID_PASSWORD", "Password verification failed.");
  }
}

async function permanentlyDeleteAttachment(
  db: TrashDb,
  actor: TrashActor,
  input: PermanentDeleteInput,
  context: {
    storage: AttachmentStorage;
    rootClientId: string;
    verifiedPasswordHash: string;
    verifiedUserVersion: number;
  },
): Promise<TrashMutationResponse> {
  // Phase 1 persists durable PURGE_PENDING intent before external storage I/O.
  // The version is intentionally left unchanged so a client can retry the
  // exact same confirmed request after an interrupted object deletion.
  const phaseOne = (await db.$transaction(async (tx: TrashDb) => {
    await lockClientRow(tx, context.rootClientId);
    await lockAndVerifyActor(
      tx,
      actor.userId,
      context.verifiedPasswordHash,
      context.verifiedUserVersion,
    );
    const row = (await tx.attachment.findUnique({
      where: { id: input.entityId },
    })) as AttachmentRow | null;
    if (!row) throw notFound();
    if (!row.deletedAt) throw notDeletedError();
    if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
    if (row.storageState !== "PURGE_PENDING") {
      const updated = await tx.attachment.updateMany({
        where: {
          id: row.id,
          deletedAt: { not: null },
          storageState: row.storageState,
          version: input.expectedVersion,
        },
        data: { storageState: "PURGE_PENDING" },
      });
      if (updated.count !== 1) throw staleError();
    }
    return { storageKey: row.storageKey };
  })) as { storageKey: string };

  // Phase 2: remove the private object outside the database transaction.
  // R2 delete is idempotent, so retries after partial failure are safe.
  try {
    await context.storage.delete(phaseOne.storageKey);
  } catch {
    throw new TrashServiceError(
      503,
      "ATTACHMENT_PURGE_RETRY",
      "The private stored file could not be removed yet. The attachment remains in Trash with permanent deletion pending; retry permanent deletion to finish.",
      { retryable: true },
    );
  }

  // Phase 3: only after object removal, delete metadata and write minimal audit
  // in one transaction. If this transaction fails, the durable PURGE_PENDING
  // row remains and a retry safely deletes the already-absent object again.
  await db.$transaction(async (tx: TrashDb) => {
    await lockClientRow(tx, context.rootClientId);
    await lockAndVerifyActor(
      tx,
      actor.userId,
      context.verifiedPasswordHash,
      context.verifiedUserVersion,
    );
    const row = (await tx.attachment.findUnique({
      where: { id: input.entityId },
    })) as AttachmentRow | null;
    if (!row) throw notFound();
    if (!row.deletedAt) throw notDeletedError();
    if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
    if (row.storageState !== "PURGE_PENDING") {
      throw new TrashServiceError(
        409,
        "STALE_VERSION",
        "This record was changed by someone else. Reload and try again.",
        { currentVersion: Number(row.version) },
      );
    }
    const deleted = await tx.attachment.deleteMany({
      where: {
        id: row.id,
        deletedAt: { not: null },
        storageState: "PURGE_PENDING",
        version: input.expectedVersion,
      },
    });
    if (deleted.count !== 1) throw staleError();
    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "Attachment",
      entityId: row.id,
      action: "trash.permanently_deleted",
      metadata: { entityType: "Attachment", counts: { attachments: 1 } },
    });
  });

  return {
    ok: true,
    entityType: "Attachment",
    entityId: input.entityId,
    counts: { attachments: 1 },
  };
}

export async function permanentlyDeleteRecord(
  db: TrashDb,
  actor: TrashActor,
  input: PermanentDeleteInput,
  options: { now?: Date; storage?: AttachmentStorage } = {},
): Promise<TrashMutationResponse> {
  await assertActiveActor(db, actor);
  const now = options.now ?? new Date();
  const expectedConfirmation = permanentDeleteConfirmationFor(
    input.entityType,
    input.entityId,
  );
  if (input.confirmation.trim() !== expectedConfirmation) {
    throw new TrashServiceError(
      400,
      "CONFIRMATION_MISMATCH",
      `Confirmation must exactly match ${expectedConfirmation}.`,
    );
  }

  const rate = await consumeRateLimit(db, {
    ...PERMANENT_DELETE_RATE_LIMIT,
    scope: PERMANENT_DELETE_RATE_LIMIT_SCOPE,
    identifier: actor.userId,
    now,
  });
  if (!rate.allowed) {
    throw new TrashServiceError(
      429,
      "RATE_LIMITED",
      "Too many permanent deletion attempts. Try again later.",
    );
  }

  const user = (await db.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, role: true, state: true, passwordHash: true, version: true },
  })) as {
    id: string;
    role: string;
    state: string;
    passwordHash: string | null;
    version: number;
  } | null;
  if (!user || user.role !== "ADMIN" || user.state !== "ACTIVE" || !user.passwordHash) {
    throw new TrashServiceError(403, "INVALID_PASSWORD", "Password verification failed.");
  }
  const verifiedPasswordHash = user.passwordHash;
  const verifiedUserVersion = Number(user.version);
  let passwordOk = false;
  if (input.password.length <= PASSWORD_MAX_LENGTH) {
    passwordOk = await verifyPassword(input.password, verifiedPasswordHash);
  }
  if (!passwordOk) {
    throw new TrashServiceError(403, "INVALID_PASSWORD", "Password verification failed.");
  }
  const rootClientId = await resolveRootClientId(db, input);

  if (input.entityType === "Attachment") {
    if (!options.storage) {
      throw new TrashServiceError(
        503,
        "STORAGE_UNAVAILABLE",
        "Private attachment storage is not available.",
      );
    }
    return permanentlyDeleteAttachment(db, actor, input, {
      storage: options.storage,
      rootClientId,
      verifiedPasswordHash,
      verifiedUserVersion,
    });
  }

  let counts: Record<string, number> = {};

  await db.$transaction(async (tx: TrashDb) => {
    // Lock the root Client first (same order as client/call services), then
    // re-check the actor credential under a User row lock before irreversible
    // deletion so a concurrent deactivation/password change cannot race the
    // out-of-transaction PBKDF2 proof.
    await lockClientRow(tx, rootClientId);
    const actorRows = await tx.$queryRaw`
      SELECT id FROM \`User\` WHERE id = ${actor.userId} FOR UPDATE
    `;
    if (!Array.isArray(actorRows) || actorRows.length === 0) {
      throw new TrashServiceError(403, "INVALID_PASSWORD", "Password verification failed.");
    }
    const currentActor = (await tx.user.findUnique({
      where: { id: actor.userId },
      select: { role: true, state: true, passwordHash: true, version: true },
    })) as {
      role: string;
      state: string;
      passwordHash: string | null;
      version: number;
    } | null;
    if (
      !currentActor ||
      currentActor.role !== "ADMIN" ||
      currentActor.state !== "ACTIVE" ||
      currentActor.passwordHash !== verifiedPasswordHash ||
      Number(currentActor.version) !== verifiedUserVersion
    ) {
      throw new TrashServiceError(403, "INVALID_PASSWORD", "Password verification failed.");
    }
    switch (input.entityType) {
      case "Client": {
        const row = (await tx.client.findUnique({
          where: { id: input.entityId },
        })) as ClientRow | null;
        if (!row) throw notFound();
        if (!row.deletedAt) throw notDeletedError();
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        const attachmentCount = Number(
          await tx.attachment.count({ where: { clientId: row.id } }),
        );
        if (attachmentCount > 0) {
          throw new TrashServiceError(
            409,
            "CLIENT_HAS_ATTACHMENTS",
            CLIENT_ATTACHMENT_PERMANENT_DELETE_WARNING,
          );
        }
        const commercialCount =
          Number(await tx.proposal.count({ where: { clientId: row.id } })) +
          Number(await tx.project.count({ where: { clientId: row.id } }));
        if (commercialCount > 0) {
          throw new TrashServiceError(
            409,
            "CLIENT_HAS_COMMERCIAL_RECORDS",
            "Permanently delete this client's proposals and projects from Trash first.",
          );
        }
        const callLogs = (await tx.callLog.findMany({
          where: { clientId: row.id },
          select: { id: true },
        })) as Array<{ id: string }>;
        const callLogIds = callLogs.map((entry) => entry.id);
        const comments =
          callLogIds.length > 0
            ? ((await tx.comment.findMany({
                where: { callLogId: { in: callLogIds } },
                select: { id: true },
              })) as Array<{ id: string }>)
            : [];
        const commentIds = comments.map((entry) => entry.id);

        const mentionCount =
          commentIds.length > 0
            ? Number(
                (
                  await tx.mention.deleteMany({
                    where: { commentId: { in: commentIds } },
                  })
                ).count,
              )
            : 0;
        const commentCount =
          callLogIds.length > 0
            ? Number(
                (
                  await tx.comment.deleteMany({
                    where: { callLogId: { in: callLogIds } },
                  })
                ).count,
              )
            : 0;
        const noteReadCount =
          callLogIds.length > 0
            ? Number(
                (
                  await tx.noteRead.deleteMany({
                    where: { callLogId: { in: callLogIds } },
                  })
                ).count,
              )
            : 0;
        const callLogCount = Number(
          (await tx.callLog.deleteMany({ where: { clientId: row.id } })).count,
        );
        const callDraftCount = Number(
          (await tx.callDraft.deleteMany({ where: { clientId: row.id } })).count,
        );
        const stageHistoryCount = Number(
          (await tx.stageHistory.deleteMany({ where: { clientId: row.id } })).count,
        );
        const clientServiceCount = Number(
          (await tx.clientService.deleteMany({ where: { clientId: row.id } })).count,
        );
        await tx.client.updateMany({
          where: { id: row.id },
          data: { primaryContactId: null },
        });
        const contactCount = Number(
          (await tx.contact.deleteMany({ where: { clientId: row.id } })).count,
        );
        const deleted = await tx.client.deleteMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
        });
        if (deleted.count !== 1) throw staleError();
        counts = {
          contacts: contactCount,
          callLogs: callLogCount,
          comments: commentCount,
          noteReads: noteReadCount,
          mentions: mentionCount,
          callDrafts: callDraftCount,
          stageHistory: stageHistoryCount,
          clientServices: clientServiceCount,
          attachments: 0,
        };
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Client",
          entityId: row.id,
          action: "trash.permanently_deleted",
          metadata: { entityType: "Client", counts },
        });
        return;
      }
      case "Contact": {
        const row = (await tx.contact.findUnique({
          where: { id: input.entityId },
        })) as ContactRow | null;
        if (!row) throw notFound();
        if (!row.deletedAt) throw notDeletedError();
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        const callCount = Number(
          await tx.callLog.count({ where: { contactId: row.id } }),
        );
        if (callCount > 0) {
          throw new TrashServiceError(
            409,
            "DEPENDENT_CALL_LOGS",
            CONTACT_CALL_DEPENDENCY_WARNING,
          );
        }
        const client = (await tx.client.findUnique({
          where: { id: row.clientId },
          select: { id: true, primaryContactId: true },
        })) as { id: string; primaryContactId: string | null } | null;
        if (client?.primaryContactId === row.id) {
          await ensurePrimaryContact(tx, client.id, actor.userId, "contact_permanently_deleted");
        }
        const deleted = await tx.contact.deleteMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
        });
        if (deleted.count !== 1) throw staleError();
        counts = { contacts: 1, callLogs: 0 };
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Contact",
          entityId: row.id,
          action: "trash.permanently_deleted",
          metadata: { entityType: "Contact", counts },
        });
        return;
      }
      case "CallLog": {
        const row = (await tx.callLog.findUnique({
          where: { id: input.entityId },
        })) as CallLogRow | null;
        if (!row) throw notFound();
        if (!row.deletedAt) throw notDeletedError();
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        const comments = (await tx.comment.findMany({
          where: { callLogId: row.id },
          select: { id: true },
        })) as Array<{ id: string }>;
        const commentIds = comments.map((entry) => entry.id);
        const mentionCount =
          commentIds.length > 0
            ? Number(
                (
                  await tx.mention.deleteMany({
                    where: { commentId: { in: commentIds } },
                  })
                ).count,
              )
            : 0;
        const commentCount = Number(
          (await tx.comment.deleteMany({ where: { callLogId: row.id } })).count,
        );
        const noteReadCount = Number(
          (await tx.noteRead.deleteMany({ where: { callLogId: row.id } })).count,
        );
        const deleted = await tx.callLog.deleteMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
        });
        if (deleted.count !== 1) throw staleError();
        await recalculateLastContactedAt(
          tx,
          row.clientId,
          actor.userId,
          "call_permanently_deleted",
        );
        counts = {
          callLogs: 1,
          comments: commentCount,
          noteReads: noteReadCount,
          mentions: mentionCount,
        };
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "CallLog",
          entityId: row.id,
          action: "trash.permanently_deleted",
          metadata: { entityType: "CallLog", counts },
        });
        return;
      }
      case "Comment": {
        const row = (await tx.comment.findUnique({
          where: { id: input.entityId },
        })) as CommentRow | null;
        if (!row) throw notFound();
        if (!row.deletedAt) throw notDeletedError();
        if (row.version !== input.expectedVersion) throw staleError(Number(row.version));
        const mentionCount = Number(
          (await tx.mention.deleteMany({ where: { commentId: row.id } })).count,
        );
        const deleted = await tx.comment.deleteMany({
          where: { id: row.id, deletedAt: { not: null }, version: input.expectedVersion },
        });
        if (deleted.count !== 1) throw staleError();
        counts = { comments: 1, mentions: mentionCount };
        await writeAudit(tx, {
          actorId: actor.userId,
          entityType: "Comment",
          entityId: row.id,
          action: "trash.permanently_deleted",
          metadata: { entityType: "Comment", counts },
        });
        return;
      }
      case "Attachment": {
        // Handled before the shared transaction by permanentlyDeleteAttachment,
        // which persists PURGE_PENDING before external object deletion.
        throw new TrashServiceError(
          500,
          "INTERNAL_ERROR",
          "Unable to complete the request.",
        );
      }
    }
  });

  return {
    ok: true,
    entityType: input.entityType,
    entityId: input.entityId,
    counts,
  };
}
