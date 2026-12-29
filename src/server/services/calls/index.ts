import type { AuthDb } from "@/server/auth/session";
import { PermissionError } from "@/server/permissions";
import {
  getStageInvariantIssues,
  isOpenStage,
  type ClientStageValue,
} from "@/lib/validation/clients";
import { resolveTimeZone } from "@/lib/validation/clients/dates";
import {
  callDraftPayloadSchema,
  CONNECTED_CALL_OUTCOMES,
  renderCommentText,
  type CallDraftPayload,
  type CallOutcomeValue,
  type CreateCommentInput,
  type DiscardCallDraftInput,
  type ListCallNotesQuery,
  type ListCommentsQuery,
  type PublishCallNoteInput,
  type UpsertCallDraftInput,
} from "@/lib/validation/calls";

import { notify, notifyEveryone } from "@/server/services/work/notifications";
export type CallsDb = AuthDb;

export type CallActor = { userId: string };

export class CallServiceError extends Error {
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
    this.name = "CallServiceError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type CallAuthorSummary = { id: string; name: string };

export type CallNoteResponse = {
  id: string;
  clientId: string;
  client: {
    id: string;
    clientCode: string;
    brandName: string;
    stage: string;
    version: number;
    doNotContact: boolean;
  };
  contactId: string;
  contact: { id: string; name: string; title: string | null };
  author: CallAuthorSummary;
  calledAt: string;
  outcome: CallOutcomeValue;
  businessInfo: string | null;
  discussion: string | null;
  needs: string | null;
  budgetTimeline: string | null;
  objections: string | null;
  nextAction: string | null;
  nextActionAt: string | null;
  needsTeamInput: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  isRead: boolean;
  readAt: string | null;
  commentCount: number;
};

export type CallNoteListResponse = {
  items: CallNoteResponse[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  unreadCount: number;
};

export type NextActionDecision = "applied" | "preserved" | "override_confirmed" | "not_provided";

export type PublishCallNoteResponse = {
  note: CallNoteResponse;
  client: {
    id: string;
    clientCode: string;
    brandName: string;
    stage: string;
    version: number;
    nextAction: string | null;
    nextActionAt: string | null;
    lastContactedAt: string | null;
    doNotContact: boolean;
  };
  status: {
    lateCall: boolean;
    nextActionDecision: NextActionDecision;
    clientFieldsUpdated: string[];
    latestCalledAt: string;
  };
  followUp: {
    kind: "client_next_action";
    clientId: string;
    nextAction: string | null;
    nextActionAt: string | null;
    duplicatesTaskOrEvent: false;
  } | null;
  meetingFormPrefill: {
    kind: "meeting_form_prefill";
    outcome: "MEETING_BOOKED";
    clientId: string;
    clientName: string;
    contactId: string;
    contactName: string;
    callLogId: string;
    calledAt: string;
    startsAt: null;
    endsAt: null;
    requiresExplicitTime: true;
  } | null;
};

export type CallDraftResponse = {
  draft: {
    clientId: string;
    payload: unknown;
    updatedAt: string;
  } | null;
};

export type CommentMentionResponse = { userId: string; name: string };

export type CommentResponse = {
  id: string;
  callLogId: string;
  author: CallAuthorSummary;
  body: string;
  renderedText: string;
  mentions: CommentMentionResponse[];
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type CommentListResponse = {
  items: CommentResponse[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

export type CallContextResponse = {
  client: {
    id: string;
    clientCode: string;
    brandName: string;
    stage: string;
    version: number;
    doNotContact: boolean;
    doNotContactReason: string | null;
    nextAction: string | null;
    nextActionAt: string | null;
    lastContactedAt: string | null;
    primaryContactId: string | null;
    updatedAt: string;
  };
  contacts: Array<{
    id: string;
    name: string;
    title: string | null;
    phone: string | null;
    email: string | null;
    isPrimary: boolean;
  }>;
  canInitiateCall: boolean;
  outreachBlockedReason: string | null;
  nextActionRequired: boolean;
  latestCalledAt: string | null;
  serverNow: string;
};

export type CallMembersResponse = {
  members: Array<{ id: string; name: string }>;
  viewer: { id: string; name: string; timezone: string };
};

type ClientRow = {
  id: string;
  clientCode: string;
  brandName: string;
  stage: string;
  version: number;
  ownerId: string;
  nextAction: string | null;
  nextActionAt: Date | null;
  lastContactedAt: Date | null;
  lostReason: string | null;
  lostReasonDetail: string | null;
  doNotContact: boolean;
  doNotContactReason: string | null;
  primaryContactId: string | null;
  updatedAt: Date;
};

type CallLogRow = {
  id: string;
  clientId: string;
  contactId: string;
  authorId: string;
  calledAt: Date;
  outcome: CallOutcomeValue;
  businessInfo: string | null;
  discussion: string | null;
  needs: string | null;
  budgetTimeline: string | null;
  objections: string | null;
  nextAction: string | null;
  nextActionAt: Date | null;
  needsTeamInput: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

const STALE_MESSAGE = "This record was changed by someone else. Reload and try again.";

function notFound(message = "Client not found."): CallServiceError {
  return new CallServiceError(404, "NOT_FOUND", message);
}

function staleError(currentVersion?: number): CallServiceError {
  return new CallServiceError(
    409,
    "STALE_VERSION",
    STALE_MESSAGE,
    currentVersion === undefined ? undefined : { currentVersion },
  );
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/**
 * Re-checks active ADMIN membership against MySQL on every service call so
 * direct service usage cannot bypass the request-level guard.
 */
async function assertActiveActor(db: CallsDb, actor: CallActor): Promise<void> {
  const user = await db.user.findUnique({
    where: { id: actor.userId },
    select: { state: true, role: true },
  });
  if (!user) throw new PermissionError("Authentication required.", 401);
  if (user.state !== "ACTIVE" || user.role !== "ADMIN") {
    throw new PermissionError("Access denied.", 403);
  }
}

async function lockActiveClient(tx: CallsDb, clientId: string): Promise<ClientRow> {
  const rows = await tx.$queryRaw`
    SELECT id FROM Client WHERE id = ${clientId} AND deletedAt IS NULL FOR UPDATE
  `;
  if (!Array.isArray(rows) || rows.length === 0) throw notFound();
  const client = await tx.client.findFirst({ where: { id: clientId, deletedAt: null } });
  if (!client) throw notFound();
  return client as ClientRow;
}

async function findActiveClient(db: CallsDb, clientId: string): Promise<ClientRow> {
  const client = await db.client.findFirst({ where: { id: clientId, deletedAt: null } });
  if (!client) throw notFound();
  return client as ClientRow;
}

async function writeAudit(
  tx: CallsDb,
  input: {
    actorId: string;
    entityType: "CallLog" | "Client" | "Comment";
    entityId: string;
    action: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  await tx.activityLog.create({
    data: {
      actorId: input.actorId,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      metadata: input.metadata,
    },
  });
}

function mapNote(
  row: CallLogRow,
  client: Pick<ClientRow, "id" | "clientCode" | "brandName" | "stage" | "version" | "doNotContact">,
  contact: { id: string; name: string; title: string | null },
  author: CallAuthorSummary,
  readAt: Date | null,
  commentCount: number,
): CallNoteResponse {
  return {
    id: row.id,
    clientId: row.clientId,
    client: {
      id: client.id,
      clientCode: client.clientCode,
      brandName: client.brandName,
      stage: client.stage,
      version: client.version,
      doNotContact: client.doNotContact,
    },
    contactId: row.contactId,
    contact: { id: contact.id, name: contact.name, title: contact.title ?? null },
    author: { id: author.id, name: author.name },
    calledAt: toIso(row.calledAt) as string,
    outcome: row.outcome,
    businessInfo: row.businessInfo,
    discussion: row.discussion,
    needs: row.needs,
    budgetTimeline: row.budgetTimeline,
    objections: row.objections,
    nextAction: row.nextAction,
    nextActionAt: toIso(row.nextActionAt),
    needsTeamInput: Boolean(row.needsTeamInput),
    version: row.version,
    createdAt: toIso(row.createdAt) as string,
    updatedAt: toIso(row.updatedAt) as string,
    isRead: readAt !== null,
    readAt: toIso(readAt),
    commentCount,
  };
}

async function loadNoteForViewer(
  db: CallsDb,
  actor: CallActor,
  noteId: string,
): Promise<CallNoteResponse> {
  const row = (await db.callLog.findFirst({
    where: { id: noteId, deletedAt: null, client: { deletedAt: null } },
    include: {
      client: {
        select: {
          id: true,
          clientCode: true,
          brandName: true,
          stage: true,
          version: true,
          doNotContact: true,
          deletedAt: true,
        },
      },
      contact: { select: { id: true, name: true, title: true } },
      author: { select: { id: true, name: true } },
      noteReads: { where: { userId: actor.userId }, take: 1, select: { readAt: true } },
    },
  })) as
    | (CallLogRow & {
        client: {
          id: string;
          clientCode: string;
          brandName: string;
          stage: string;
          version: number;
          doNotContact: boolean;
        };
        contact: { id: string; name: string; title: string | null };
        author: CallAuthorSummary;
        noteReads: Array<{ readAt: Date }>;
      })
    | null;
  if (!row) throw notFound("Call note not found.");
  const commentCount = Number(
    await db.comment.count({ where: { callLogId: row.id, deletedAt: null } }),
  );
  return mapNote(
    row,
    row.client,
    row.contact,
    row.author,
    row.noteReads[0]?.readAt ?? null,
    commentCount,
  );
}

export async function listCallNotes(
  db: CallsDb,
  actor: CallActor,
  query: ListCallNotesQuery,
): Promise<CallNoteListResponse> {
  await assertActiveActor(db, actor);
  const scopedClient = query.clientId
    ? await findActiveClient(db, query.clientId)
    : null;

  const page = Math.max(1, query.page);
  const pageSize = Math.min(Math.max(1, query.pageSize), 100);
  const baseWhere: Record<string, unknown> = {
    deletedAt: null,
    client: { deletedAt: null },
  };
  if (scopedClient) baseWhere.clientId = scopedClient.id;

  const where: Record<string, unknown> = { ...baseWhere };
  if (query.outcome) where.outcome = query.outcome;
  if (query.updatedSince) where.updatedAt = { gte: query.updatedSince };
  if (query.unseen === true) {
    where.noteReads = { none: { userId: actor.userId } };
  }

  const unreadWhere: Record<string, unknown> = {
    ...baseWhere,
    noteReads: { none: { userId: actor.userId } },
  };

  const [total, rows, unreadCount] = await Promise.all([
    db.callLog.count({ where }),
    db.callLog.findMany({
      where,
      orderBy: [{ calledAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        client: {
          select: {
            id: true,
            clientCode: true,
            brandName: true,
            stage: true,
            version: true,
            doNotContact: true,
          },
        },
        contact: { select: { id: true, name: true, title: true } },
        author: { select: { id: true, name: true } },
        noteReads: { where: { userId: actor.userId }, take: 1, select: { readAt: true } },
      },
    }),
    db.callLog.count({ where: unreadWhere }),
  ]);

  const noteRows = rows as Array<
    CallLogRow & {
      client: Pick<
        ClientRow,
        "id" | "clientCode" | "brandName" | "stage" | "version" | "doNotContact"
      >;
      contact: { id: string; name: string; title: string | null };
      author: CallAuthorSummary;
      noteReads: Array<{ readAt: Date }>;
    }
  >;
  const ids = noteRows.map((row) => row.id);
  const commentCounts = new Map<string, number>();
  if (ids.length > 0) {
    const grouped = (await db.comment.groupBy({
      by: ["callLogId"],
      where: { callLogId: { in: ids }, deletedAt: null },
      _count: { _all: true },
    })) as Array<{ callLogId: string; _count: { _all: number } }>;
    for (const entry of grouped) {
      commentCounts.set(entry.callLogId, Number(entry._count?._all ?? 0));
    }
  }

  const items = noteRows.map((row) =>
    mapNote(
      row,
      row.client,
      row.contact,
      row.author,
      row.noteReads[0]?.readAt ?? null,
      commentCounts.get(row.id) ?? 0,
    ),
  );

  const totalNumber = Number(total ?? 0);
  return {
    items,
    page,
    pageSize,
    total: totalNumber,
    totalPages: Math.ceil(totalNumber / pageSize),
    unreadCount: Number(unreadCount ?? 0),
  };
}

export async function listCallMembers(
  db: CallsDb,
  actor: CallActor,
): Promise<CallMembersResponse> {
  await assertActiveActor(db, actor);
  const [members, viewer] = await Promise.all([
    db.user.findMany({
      where: { state: "ACTIVE", role: "ADMIN" },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true },
    }),
    db.user.findUnique({
      where: { id: actor.userId },
      select: { id: true, name: true, timezone: true },
    }),
  ]);
  const memberRows = members as Array<{ id: string; name: string }>;
  const viewerRow = viewer as { id: string; name: string; timezone: string | null } | null;
  return {
    members: memberRows.map((member) => ({ id: member.id, name: member.name })),
    viewer: {
      id: viewerRow?.id ?? actor.userId,
      name: viewerRow?.name ?? "",
      timezone: resolveTimeZone(viewerRow?.timezone),
    },
  };
}

export async function getCallNote(
  db: CallsDb,
  actor: CallActor,
  noteId: string,
): Promise<{ note: CallNoteResponse }> {
  await assertActiveActor(db, actor);
  return { note: await loadNoteForViewer(db, actor, noteId) };
}

export async function getCallContext(
  db: CallsDb,
  actor: CallActor,
  clientId: string,
  options: { now?: Date } = {},
): Promise<CallContextResponse> {
  await assertActiveActor(db, actor);
  const client = await findActiveClient(db, clientId);
  const [contacts, latestCall] = await Promise.all([
    db.contact.findMany({
      where: { clientId: client.id, deletedAt: null },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true, title: true, phone: true, email: true },
    }),
    db.callLog.findFirst({
      where: { clientId: client.id, deletedAt: null },
      orderBy: [{ calledAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: { calledAt: true },
    }),
  ]);
  const now = options.now ?? new Date();
  const contactRows = contacts as Array<{
    id: string;
    name: string;
    title: string | null;
    phone: string | null;
    email: string | null;
  }>;
  return {
    client: {
      id: client.id,
      clientCode: client.clientCode,
      brandName: client.brandName,
      stage: client.stage,
      version: client.version,
      doNotContact: client.doNotContact,
      doNotContactReason: client.doNotContactReason,
      nextAction: client.nextAction,
      nextActionAt: toIso(client.nextActionAt),
      lastContactedAt: toIso(client.lastContactedAt),
      primaryContactId: client.primaryContactId,
      updatedAt: toIso(client.updatedAt) as string,
    },
    contacts: contactRows.map((contact) => ({
      id: contact.id,
      name: contact.name,
      title: contact.title,
      phone: contact.phone,
      email: contact.email,
      isPrimary: client.primaryContactId === contact.id,
    })),
    canInitiateCall: !client.doNotContact,
    outreachBlockedReason: client.doNotContact
      ? client.doNotContactReason?.trim() || "Client is marked do-not-contact."
      : null,
    nextActionRequired: isOpenStage(client.stage as ClientStageValue),
    latestCalledAt: toIso(latestCall?.calledAt as Date | null | undefined),
    serverNow: now.toISOString(),
  };
}

export async function publishCallNote(
  db: CallsDb,
  actor: CallActor,
  input: PublishCallNoteInput,
  options: { now?: Date } = {},
): Promise<PublishCallNoteResponse> {
  const now = options.now ?? new Date();
  const calledAt = input.calledAt;

  return db.$transaction(async (tx: CallsDb) => {
    await assertActiveActor(tx, actor);
    const client = await lockActiveClient(tx, input.clientId);

    if (client.doNotContact) {
      throw new CallServiceError(
        409,
        "DO_NOT_CONTACT",
        "Client is marked do-not-contact. Call outreach and note publication are blocked.",
        { field: "doNotContact" },
      );
    }

    if (input.expectedClientVersion !== client.version) {
      throw staleError(client.version);
    }

    const contact = (await tx.contact.findFirst({
      where: { id: input.contactId, clientId: client.id, deletedAt: null },
      select: { id: true, name: true, title: true },
    })) as { id: string; name: string; title: string | null } | null;
    if (!contact) {
      throw new CallServiceError(
        400,
        "INVALID_CONTACT",
        "Contact must exist, be active and belong to the selected client.",
        { field: "contactId" },
      );
    }

    const nextAction = input.nextAction ?? null;
    const nextActionAt = input.nextActionAt ?? null;
    const openLead = isOpenStage(client.stage as ClientStageValue);
    if (openLead) {
      if (!nextAction) {
        throw new CallServiceError(
          400,
          "NEXT_ACTION_REQUIRED",
          "A next action is required for open clients.",
          { field: "nextAction" },
        );
      }
      if (!nextActionAt) {
        throw new CallServiceError(
          400,
          "NEXT_ACTION_DATE_REQUIRED",
          "A next action date is required for open clients.",
          { field: "nextActionAt" },
        );
      }
    }

    const latestEligible = (await tx.callLog.findFirst({
      where: { clientId: client.id, deletedAt: null },
      orderBy: [{ calledAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: { calledAt: true },
    })) as { calledAt: Date } | null;
    const latestBefore = latestEligible?.calledAt ?? null;
    const lateRelativeToCall =
      latestBefore !== null && calledAt.getTime() < latestBefore.getTime();
    const lateRelativeToClientEdit =
      client.updatedAt instanceof Date && client.updatedAt.getTime() > calledAt.getTime();
    const lateCall = lateRelativeToCall || lateRelativeToClientEdit;

    const existingDecision = Boolean(client.nextAction || client.nextActionAt);
    const actionProvided = nextAction !== null || nextActionAt !== null;
    const confirmOverride = input.confirmNextActionOverride === true;

    let decision: NextActionDecision;
    let applyNextAction = false;
    if (!actionProvided) {
      decision = "not_provided";
    } else if (lateCall && existingDecision && !confirmOverride) {
      decision = "preserved";
    } else if (lateCall && existingDecision && confirmOverride) {
      decision = "override_confirmed";
      applyNextAction = true;
    } else {
      decision = "applied";
      applyNextAction = true;
    }

    const effectiveAction = applyNextAction ? nextAction : client.nextAction;
    const effectiveActionAt = applyNextAction ? nextActionAt : client.nextActionAt;
    const issues = getStageInvariantIssues(
      {
        stage: client.stage as ClientStageValue,
        nextAction: effectiveAction,
        nextActionAt: effectiveActionAt,
        lostReason: client.lostReason as never,
        lostReasonDetail: client.lostReasonDetail,
      },
      now,
    );
    if (issues.length > 0) {
      const issue = issues[0]!;
      throw new CallServiceError(400, issue.code, issue.message, { field: issue.field });
    }

    const created = (await tx.callLog.create({
      data: {
        clientId: client.id,
        contactId: contact.id,
        authorId: actor.userId,
        calledAt,
        outcome: input.outcome,
        businessInfo: input.businessInfo ?? null,
        discussion: input.discussion ?? null,
        needs: input.needs ?? null,
        budgetTimeline: input.budgetTimeline ?? null,
        objections: input.objections ?? null,
        nextAction,
        nextActionAt,
        needsTeamInput: input.needsTeamInput === true,
        version: 0,
      },
    })) as CallLogRow;

    // lastContactedAt always reflects the newest actual calledAt among
    // eligible (non-deleted) notes, never the creation time of a late note.
    const latestAfter = (await tx.callLog.findFirst({
      where: { clientId: client.id, deletedAt: null },
      orderBy: [{ calledAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: { calledAt: true },
    })) as { calledAt: Date } | null;
    const lastContactedAt = latestAfter?.calledAt ?? calledAt;

    const updateData: Record<string, unknown> = {
      lastContactedAt,
      updatedById: actor.userId,
      version: { increment: 1 },
    };
    const clientFieldsUpdated: string[] = ["lastContactedAt"];
    if (applyNextAction) {
      updateData.nextAction = nextAction;
      updateData.nextActionAt = nextActionAt;
      clientFieldsUpdated.push("nextAction", "nextActionAt");
    }

    const updated = await tx.client.updateMany({
      where: { id: client.id, deletedAt: null, version: input.expectedClientVersion },
      data: updateData,
    });
    if (updated.count !== 1) throw staleError();

    await tx.noteRead.upsert({
      where: { callLogId_userId: { callLogId: created.id, userId: actor.userId } },
      create: { callLogId: created.id, userId: actor.userId, readAt: now },
      update: { readAt: now },
    });

    await tx.callDraft.deleteMany({
      where: { authorId: actor.userId, clientId: client.id },
    });

    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "CallLog",
      entityId: created.id,
      action: "call_log.created",
      metadata: {
        clientId: client.id,
        contactId: contact.id,
        outcome: input.outcome,
        calledAt: calledAt.toISOString(),
        needsTeamInput: input.needsTeamInput === true,
        hasDiscussion: Boolean(input.discussion),
        lateCall,
        nextActionDecision: decision,
      },
    });
    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "Client",
      entityId: client.id,
      action: "client.call_note_applied",
      metadata: {
        callLogId: created.id,
        fields: clientFieldsUpdated,
        lateCall,
        nextActionDecision: decision,
      },
    });

    if (input.needsTeamInput === true) {
      const members = (await tx.user.findMany({
        where: { state: "ACTIVE", id: { not: actor.userId } },
        select: { id: true },
      })) as Array<{ id: string }>;
      await notify(tx, {
        recipientIds: members.map((member) => member.id),
        type: "team-input",
        title: `Team input needed: ${client.brandName}`,
        href: `/calls/${created.id}`,
        key: `team-input:${created.id}`,
      }, now);
    }
    await notifyEveryone(tx, {
      type: "system",
      title: `New call log recorded: ${client.brandName}`,
      href: `/calls/${created.id}`,
      key: `calllog-created:${created.id}`,
    }, now);

    const newVersion = client.version + 1;
    const storedClient = {
      id: client.id,
      clientCode: client.clientCode,
      brandName: client.brandName,
      stage: client.stage,
      version: newVersion,
      doNotContact: client.doNotContact,
      nextAction: applyNextAction ? nextAction : client.nextAction,
      nextActionAt: applyNextAction ? nextActionAt : client.nextActionAt,
      lastContactedAt,
    };

    const note = mapNote(
      created,
      {
        id: client.id,
        clientCode: client.clientCode,
        brandName: client.brandName,
        stage: client.stage,
        version: newVersion,
        doNotContact: client.doNotContact,
      },
      contact,
      { id: actor.userId, name: await actorName(tx, actor.userId) },
      now,
      0,
    );

    const followUp =
      input.outcome === "CALL_BACK"
        ? {
            kind: "client_next_action" as const,
            clientId: client.id,
            nextAction: storedClient.nextAction,
            nextActionAt: toIso(storedClient.nextActionAt),
            duplicatesTaskOrEvent: false as const,
          }
        : null;
    const meetingFormPrefill =
      input.outcome === "MEETING_BOOKED"
        ? {
            kind: "meeting_form_prefill" as const,
            outcome: "MEETING_BOOKED" as const,
            clientId: client.id,
            clientName: client.brandName,
            contactId: contact.id,
            contactName: contact.name,
            callLogId: created.id,
            calledAt: calledAt.toISOString(),
            startsAt: null,
            endsAt: null,
            requiresExplicitTime: true as const,
          }
        : null;

    return {
      note,
      client: {
        ...storedClient,
        nextActionAt: toIso(storedClient.nextActionAt),
        lastContactedAt: toIso(storedClient.lastContactedAt),
      },
      status: {
        lateCall,
        nextActionDecision: decision,
        clientFieldsUpdated,
        latestCalledAt: lastContactedAt.toISOString(),
      },
      followUp,
      meetingFormPrefill,
    };
  });
}

async function actorName(db: CallsDb, userId: string): Promise<string> {
  const user = (await db.user.findUnique({
    where: { id: userId },
    select: { name: true },
  })) as { name: string } | null;
  return user?.name ?? "";
}

export async function markCallNoteRead(
  db: CallsDb,
  actor: CallActor,
  noteId: string,
  options: { now?: Date } = {},
): Promise<{ noteId: string; isRead: true; readAt: string }> {
  const now = options.now ?? new Date();
  return db.$transaction(async (tx: CallsDb) => {
    await assertActiveActor(tx, actor);
    const note = (await tx.callLog.findFirst({
      where: { id: noteId, deletedAt: null, client: { deletedAt: null } },
      select: { id: true },
    })) as { id: string } | null;
    if (!note) throw notFound("Call note not found.");
    // Atomic insert-or-keep: concurrent marks collapse to one row and the
    // first read timestamp is preserved. The locking read bypasses snapshot
    // visibility so every caller returns the committed first readAt.
    await tx.$executeRaw`
      INSERT INTO \`NoteRead\` (id, callLogId, userId, readAt, createdAt)
      VALUES (${crypto.randomUUID()}, ${noteId}, ${actor.userId}, ${now}, CURRENT_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE readAt = readAt
    `;
    const rows = (await tx.$queryRaw`
      SELECT readAt FROM \`NoteRead\`
      WHERE callLogId = ${noteId} AND userId = ${actor.userId}
      FOR UPDATE
    `) as Array<{ readAt: Date | string }>;
    const readAt = rows[0]?.readAt;
    if (!readAt) throw new CallServiceError(500, "INTERNAL_ERROR", "Unable to record read marker.");
    return {
      noteId,
      isRead: true as const,
      readAt: toIso(readAt as Date | string) as string,
    };
  });
}

export async function markCallNoteUnread(
  db: CallsDb,
  actor: CallActor,
  noteId: string,
): Promise<{ noteId: string; isRead: false }> {
  return db.$transaction(async (tx: CallsDb) => {
    await assertActiveActor(tx, actor);
    const note = (await tx.callLog.findFirst({
      where: { id: noteId, deletedAt: null, client: { deletedAt: null } },
      select: { id: true },
    })) as { id: string } | null;
    if (!note) throw notFound("Call note not found.");
    await tx.noteRead.deleteMany({ where: { callLogId: noteId, userId: actor.userId } });
    return { noteId, isRead: false as const };
  });
}

function mapDraft(row: { clientId: string; payload: unknown; updatedAt: Date } | null): CallDraftResponse {
  if (!row) return { draft: null };
  return {
    draft: {
      clientId: row.clientId,
      payload: row.payload,
      updatedAt: toIso(row.updatedAt) as string,
    },
  };
}

export async function getCallDraft(
  db: CallsDb,
  actor: CallActor,
  clientId: string,
): Promise<CallDraftResponse> {
  await assertActiveActor(db, actor);
  const client = await findActiveClient(db, clientId);
  const row = (await db.callDraft.findUnique({
    where: { authorId_clientId: { authorId: actor.userId, clientId: client.id } },
    select: { clientId: true, payload: true, updatedAt: true },
  })) as { clientId: string; payload: unknown; updatedAt: Date } | null;
  return mapDraft(row);
}

export async function upsertCallDraft(
  db: CallsDb,
  actor: CallActor,
  input: UpsertCallDraftInput,
): Promise<CallDraftResponse> {
  return db.$transaction(async (tx: CallsDb) => {
    await assertActiveActor(tx, actor);
    const client = await lockActiveClient(tx, input.clientId);
    const payload: CallDraftPayload = callDraftPayloadSchema.parse(input.payload);
    if (payload.contactId) {
      const contact = (await tx.contact.findFirst({
        where: { id: payload.contactId, clientId: client.id, deletedAt: null },
        select: { id: true },
      })) as { id: string } | null;
      if (!contact) {
        throw new CallServiceError(
          400,
          "INVALID_CONTACT",
          "Contact must exist, be active and belong to the selected client.",
          { field: "payload.contactId" },
        );
      }
    }
    const row = (await tx.callDraft.upsert({
      where: { authorId_clientId: { authorId: actor.userId, clientId: client.id } },
      create: { authorId: actor.userId, clientId: client.id, payload: payload as never },
      update: { payload: payload as never },
      select: { clientId: true, payload: true, updatedAt: true },
    })) as { clientId: string; payload: unknown; updatedAt: Date };
    return mapDraft(row);
  });
}

export async function discardCallDraft(
  db: CallsDb,
  actor: CallActor,
  input: DiscardCallDraftInput,
): Promise<{ ok: true; clientId: string; discarded: boolean }> {
  return db.$transaction(async (tx: CallsDb) => {
    await assertActiveActor(tx, actor);
    const client = await lockActiveClient(tx, input.clientId);
    const deleted = await tx.callDraft.deleteMany({
      where: { authorId: actor.userId, clientId: client.id },
    });
    return { ok: true as const, clientId: client.id, discarded: Number(deleted.count ?? 0) > 0 };
  });
}

function mapComment(
  row: {
    id: string;
    callLogId: string;
    body: string;
    version?: number;
    createdAt: Date;
    updatedAt: Date;
    author: { id: string; name: string };
    mentions: Array<{ user: { id: string; name: string } }>;
  },
): CommentResponse {
  return {
    id: row.id,
    callLogId: row.callLogId,
    author: { id: row.author.id, name: row.author.name },
    body: row.body,
    renderedText: renderCommentText(row.body),
    mentions: row.mentions.map((mention) => ({
      userId: mention.user.id,
      name: mention.user.name,
    })),
    version: Number(row.version ?? 0),
    createdAt: toIso(row.createdAt) as string,
    updatedAt: toIso(row.updatedAt) as string,
  };
}

export async function listCallComments(
  db: CallsDb,
  actor: CallActor,
  noteId: string,
  query: ListCommentsQuery,
): Promise<CommentListResponse> {
  await assertActiveActor(db, actor);
  const note = (await db.callLog.findFirst({
    where: { id: noteId, deletedAt: null, client: { deletedAt: null } },
    select: { id: true },
  })) as { id: string } | null;
  if (!note) throw notFound("Call note not found.");

  const page = Math.max(1, query.page);
  const pageSize = Math.min(Math.max(1, query.pageSize), 100);
  const where = { callLogId: note.id, deletedAt: null };
  const [total, rows] = await Promise.all([
    db.comment.count({ where }),
    db.comment.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        author: { select: { id: true, name: true } },
        mentions: { include: { user: { select: { id: true, name: true } } } },
      },
    }),
  ]);
  const totalNumber = Number(total ?? 0);
  return {
    items: (
      rows as Array<{
        id: string;
        callLogId: string;
        body: string;
        createdAt: Date;
        updatedAt: Date;
        author: { id: string; name: string };
        mentions: Array<{ user: { id: string; name: string } }>;
      }>
    ).map(mapComment),
    page,
    pageSize,
    total: totalNumber,
    totalPages: Math.ceil(totalNumber / pageSize),
  };
}

export async function createCallComment(
  db: CallsDb,
  actor: CallActor,
  noteId: string,
  input: CreateCommentInput,
): Promise<{ comment: CommentResponse }> {
  return db.$transaction(async (tx: CallsDb) => {
    await assertActiveActor(tx, actor);
    const note = (await tx.callLog.findFirst({
      where: { id: noteId, deletedAt: null, client: { deletedAt: null } },
      select: { id: true },
    })) as { id: string } | null;
    if (!note) throw notFound("Call note not found.");

    const mentionIds = [...new Set(input.mentionUserIds ?? [])];
    if (mentionIds.length > 0) {
      const activeMembers = (await tx.user.findMany({
        where: { id: { in: mentionIds }, state: "ACTIVE", role: "ADMIN" },
        select: { id: true },
      })) as Array<{ id: string }>;
      const activeIds = new Set(activeMembers.map((member) => member.id));
      const invalidIds = mentionIds.filter((id) => !activeIds.has(id));
      if (invalidIds.length > 0) {
        throw new CallServiceError(
          400,
          "INVALID_MENTION",
          "Mentions must reference active admin members.",
          { field: "mentionUserIds" },
        );
      }
    }

    const created = (await tx.comment.create({
      data: {
        authorId: actor.userId,
        callLogId: note.id,
        body: input.body,
        mentions: {
          create: mentionIds.map((userId) => ({ userId })),
        },
      },
      include: {
        author: { select: { id: true, name: true } },
        mentions: { include: { user: { select: { id: true, name: true } } } },
      },
    })) as {
      id: string;
      callLogId: string;
      body: string;
      createdAt: Date;
      updatedAt: Date;
      author: { id: string; name: string };
      mentions: Array<{ user: { id: string; name: string } }>;
    };

    await writeAudit(tx, {
      actorId: actor.userId,
      entityType: "Comment",
      entityId: created.id,
      action: "comment.created",
      metadata: {
        callLogId: note.id,
        mentionCount: mentionIds.length,
        mentionUserIds: mentionIds,
      },
    });

    await notify(tx, {
      recipientIds: mentionIds.filter((id) => id !== actor.userId),
      type: "mention",
      title: "You were mentioned on a call note",
      href: `/calls/${note.id}`,
      key: `mention:${created.id}`,
    });

    return { comment: mapComment(created) };
  });
}

export { CONNECTED_CALL_OUTCOMES };
