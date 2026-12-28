import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import { PermissionError } from "@/server/permissions";
import {
  CallServiceError,
  createCallComment,
  discardCallDraft,
  getCallContext,
  getCallDraft,
  getCallNote,
  listCallComments,
  listCallMembers,
  listCallNotes,
  markCallNoteRead,
  markCallNoteUnread,
  publishCallNote,
  upsertCallDraft,
} from "@/server/services/calls";
import { publishCallNoteSchema } from "@/lib/validation/calls";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import { deleteDeliveryRows } from "./helpers/delivery-cleanup";

let databaseUrl: string;
let prisma: NodePrismaClient;

const userIds = new Set<string>();
const clientIds = new Set<string>();
const callLogIds = new Set<string>();

function emailFor(label: string) {
  return `it-calls-${label}-${randomUUID()}@example.test`;
}

async function createSyntheticUser(options: { label?: string; state?: "ACTIVE" | "PENDING" | "INACTIVE"; name?: string } = {}) {
  const user = await prisma.user.create({
    data: {
      email: emailFor(options.label ?? "user"),
      name: options.name ?? "Synthetic Calls Admin",
      role: "ADMIN",
      state: options.state ?? "ACTIVE",
    },
  });
  userIds.add(user.id);
  return user;
}

async function createSyntheticClient(
  ownerId: string,
  options: {
    stage?: "NEW" | "CONTACTED" | "INTERESTED" | "WON" | "LOST" | "NURTURE";
    doNotContact?: boolean;
    doNotContactReason?: string;
    nextAction?: string | null;
    nextActionAt?: Date | null;
  } = {},
) {
  const client = await prisma.client.create({
    data: {
      clientCode: `TC-${randomUUID().slice(0, 12)}`,
      brandName: `Synthetic Calls Brand ${randomUUID().slice(0, 6)}`,
      normalizedBrandName: `synthetic calls brand ${randomUUID()}`,
      ownerId,
      stage: options.stage ?? "NEW",
      nextAction: options.nextAction ?? null,
      nextActionAt: options.nextActionAt ?? null,
      doNotContact: options.doNotContact ?? false,
      doNotContactReason: options.doNotContactReason ?? null,
    },
  });
  clientIds.add(client.id);
  return client;
}

async function createSyntheticContact(clientId: string, name = "Synthetic Contact") {
  const contact = await prisma.contact.create({
    data: {
      clientId,
      name,
      phone: "+91 90000 00000",
      normalizedPhone: "919000000000",
    },
  });
  return contact;
}

function validPublishInput(
  clientId: string,
  contactId: string,
  expectedClientVersion: number,
  overrides: Record<string, unknown> = {},
) {
  return publishCallNoteSchema.parse({
    clientId,
    contactId,
    expectedClientVersion,
    calledAt: new Date(Date.now() + 60_000).toISOString(),
    outcome: "INTERESTED",
    discussion: "Discussed brand identity requirements.",
    needs: "Needs a full rebrand",
    objections: "Budget concern",
    nextAction: "Send proposal",
    nextActionAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...overrides,
  });
}

async function cleanup() {
  const users = [...userIds];
  const clients = [...clientIds];
  const logs = [...callLogIds];

  if (users.length > 0) {
    await prisma.mention.deleteMany({
      where: {
        OR: [{ userId: { in: users } }, { comment: { authorId: { in: users } } }],
      },
    });
    await prisma.comment.deleteMany({ where: { authorId: { in: users } } });
  }
  if (logs.length > 0) {
    await prisma.mention.deleteMany({ where: { comment: { callLogId: { in: logs } } } });
    await prisma.comment.deleteMany({ where: { callLogId: { in: logs } } });
    await prisma.noteRead.deleteMany({ where: { callLogId: { in: logs } } });
  }
  if (users.length > 0) {
    await prisma.noteRead.deleteMany({ where: { userId: { in: users } } });
    await prisma.callDraft.deleteMany({ where: { authorId: { in: users } } });
  }
  if (logs.length > 0) {
    await prisma.callLog.deleteMany({ where: { id: { in: logs } } });
  }
  if (clients.length > 0) {
    await prisma.callLog.deleteMany({ where: { clientId: { in: clients } } });
    await prisma.callDraft.deleteMany({ where: { clientId: { in: clients } } });
    await prisma.stageHistory.deleteMany({ where: { clientId: { in: clients } } });
  }
  if (users.length > 0) {
    await prisma.activityLog.deleteMany({
      where: {
        OR: [
          { actorId: { in: users } },
          { entityId: { in: users } },
          ...(clients.length > 0 ? [{ entityId: { in: clients } }] : []),
          ...(logs.length > 0 ? [{ entityId: { in: logs } }] : []),
        ],
      },
    });
  }
  if (clients.length > 0) {
    await prisma.contact.deleteMany({ where: { clientId: { in: clients } } });
    await prisma.client.updateMany({
      where: { id: { in: clients } },
      data: { primaryContactId: null },
    });
    await deleteDeliveryRows(prisma, clients);
    await prisma.client.deleteMany({ where: { id: { in: clients } } });
  }
  if (users.length > 0) {
    await prisma.session.deleteMany({ where: { userId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  }
  userIds.clear();
  clientIds.clear();
  callLogIds.clear();
}

beforeAll(() => {
  databaseUrl = getTestDatabaseUrl();
  runTestMigrations(databaseUrl);
  prisma = createNodePrismaClient(databaseUrl);
});

afterEach(async () => {
  await cleanup();
});

afterAll(async () => {
  if (prisma) await prisma.$disconnect();
});

async function expectCallError(promise: Promise<unknown>, status: number, code: string) {
  try {
    await promise;
    throw new Error(`Expected CallServiceError ${status}/${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(CallServiceError);
    const callError = error as CallServiceError;
    expect(callError.status).toBe(status);
    expect(callError.code).toBe(code);
    return callError;
  }
}

describe("call notes integration", () => {
  it("publishes a transactional note with validation, contact integrity, read marker, audit and draft removal", async () => {
    const author = await createSyntheticUser({ label: "author", name: "Author Admin" });
    const client = await createSyntheticClient(author.id);
    const contact = await createSyntheticContact(client.id, "Asha Rao");
    const otherClient = await createSyntheticClient(author.id);
    const otherContact = await createSyntheticContact(otherClient.id, "Other Contact");
    const deletedContact = await createSyntheticContact(client.id, "Deleted Contact");
    await prisma.contact.update({ where: { id: deletedContact.id }, data: { deletedAt: new Date() } });

    // Draft is saved first, then publication must remove it atomically.
    await upsertCallDraft(prisma, { userId: author.id }, { clientId: client.id, payload: { discussion: "draft text" } });

    // Wrong client contact rejected.
    await expectCallError(
      publishCallNote(
        prisma,
        { userId: author.id },
        validPublishInput(client.id, otherContact.id, 0),
      ),
      400,
      "INVALID_CONTACT",
    );
    // Deleted contact rejected.
    await expectCallError(
      publishCallNote(
        prisma,
        { userId: author.id },
        validPublishInput(client.id, deletedContact.id, 0),
      ),
      400,
      "INVALID_CONTACT",
    );
    // Open lead missing next action rejected.
    const noActionInput = validPublishInput(client.id, contact.id, 0, {
      nextAction: null,
      nextActionAt: null,
    });
    await expectCallError(
      publishCallNote(prisma, { userId: author.id }, noActionInput),
      400,
      "NEXT_ACTION_REQUIRED",
    );
    // Missing discussion for a connected outcome is rejected by schema.
    expect(() =>
      publishCallNoteSchema.parse({
        clientId: client.id,
        contactId: contact.id,
        expectedClientVersion: 0,
        calledAt: new Date().toISOString(),
        outcome: "INTERESTED",
        discussion: "  ",
      }),
    ).toThrow();
    // Invalid UTC ISO date rejected by schema.
    expect(() =>
      publishCallNoteSchema.parse({
        clientId: client.id,
        contactId: contact.id,
        expectedClientVersion: 0,
        calledAt: "2026-12-27",
        outcome: "NO_ANSWER",
      }),
    ).toThrow();

    // Draft still present after failed attempts.
    expect((await getCallDraft(prisma, { userId: author.id }, client.id)).draft?.clientId).toBe(
      client.id,
    );

    const result = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 0, {
        outcome: "MEETING_BOOKED",
        needsTeamInput: true,
        discussion: "SECRET_DISCUSSION_TEXT",
        objections: "SECRET_OBJECTION_TEXT",
      }),
    );
    callLogIds.add(result.note.id);

    expect(result.note.outcome).toBe("MEETING_BOOKED");
    expect(result.note.author).toEqual({ id: author.id, name: "Author Admin" });
    expect(result.note.contact.id).toBe(contact.id);
    expect(result.note.isRead).toBe(true);
    expect(result.note.readAt).not.toBeNull();
    expect(result.client.version).toBe(1);
    expect(result.client.nextAction).toBe("Send proposal");
    expect(result.status.nextActionDecision).toBe("applied");
    expect(result.status.lateCall).toBe(false);
    expect(result.status.clientFieldsUpdated).toContain("lastContactedAt");
    expect(result.followUp).toBeNull();
    expect(result.meetingFormPrefill).not.toBeNull();
    expect(result.meetingFormPrefill?.startsAt).toBeNull();
    expect(result.meetingFormPrefill?.endsAt).toBeNull();
    expect(result.meetingFormPrefill?.requiresExplicitTime).toBe(true);

    // Draft removed atomically, author NoteRead row exists.
    expect((await getCallDraft(prisma, { userId: author.id }, client.id)).draft).toBeNull();
    const reads = await prisma.noteRead.findMany({ where: { callLogId: result.note.id } });
    expect(reads).toHaveLength(1);
    expect(reads[0]?.userId).toBe(author.id);

    // Client persisted next action and lastContactedAt equal to actual calledAt.
    const updatedClient = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(updatedClient.version).toBe(1);
    expect(updatedClient.nextAction).toBe("Send proposal");
    expect(updatedClient.lastContactedAt?.toISOString()).toBe(result.note.calledAt);

    // Stage-neutral audit with redacted metadata.
    const logs = await prisma.activityLog.findMany({
      where: { entityId: { in: [client.id, result.note.id] } },
    });
    const callAudit = logs.find((row) => row.action === "call_log.created");
    expect(callAudit).toBeTruthy();
    expect(callAudit?.entityType).toBe("CallLog");
    const serialized = JSON.stringify(callAudit?.metadata ?? {});
    expect(serialized).not.toContain("SECRET_DISCUSSION_TEXT");
    expect(serialized).not.toContain("SECRET_OBJECTION_TEXT");
    expect(serialized).not.toContain("stage");
    expect(logs.some((row) => row.action === "client.stage_changed")).toBe(false);
    const stageHistory = await prisma.stageHistory.findMany({ where: { clientId: client.id } });
    expect(stageHistory).toHaveLength(0);

    // Closed lead does not require next action.
    const closedClient = await createSyntheticClient(author.id, { stage: "WON" });
    const closedContact = await createSyntheticContact(closedClient.id);
    const closedResult = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(closedClient.id, closedContact.id, 0, {
        outcome: "NO_ANSWER",
        discussion: null,
        nextAction: null,
        nextActionAt: null,
      }),
    );
    callLogIds.add(closedResult.note.id);
    expect(closedResult.note.discussion).toBeNull();
    expect(closedResult.followUp).toBeNull();

    // CALL_BACK links to the same client next action and never duplicates task/event.
    const callback = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 1, {
        calledAt: new Date(Date.now() + 120_000).toISOString(),
        outcome: "CALL_BACK",
        nextAction: "Call back next week",
        nextActionAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    );
    callLogIds.add(callback.note.id);
    expect(callback.followUp).not.toBeNull();
    expect(callback.followUp?.kind).toBe("client_next_action");
    expect(callback.followUp?.duplicatesTaskOrEvent).toBe(false);
    expect(callback.client.nextAction).toBe("Call back next week");
    const clientAfterCallback = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(clientAfterCallback.nextAction).toBe("Call back next week");
    expect(clientAfterCallback.version).toBe(2);
  });

  it("blocks call initiation and note publication for do-not-contact clients while preserving DNC", async () => {
    const author = await createSyntheticUser({ label: "dnc" });
    const client = await createSyntheticClient(author.id, {
      doNotContact: true,
      doNotContactReason: "Requested no calls",
    });
    const contact = await createSyntheticContact(client.id);

    const context = await getCallContext(prisma, { userId: author.id }, client.id);
    expect(context.canInitiateCall).toBe(false);
    expect(context.outreachBlockedReason).toBe("Requested no calls");

    await expectCallError(
      publishCallNote(
        prisma,
        { userId: author.id },
        validPublishInput(client.id, contact.id, 0),
      ),
      409,
      "DO_NOT_CONTACT",
    );

    const stored = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(stored.doNotContact).toBe(true);
    expect(stored.doNotContactReason).toBe("Requested no calls");
    expect(stored.version).toBe(0);
    expect(await prisma.callLog.count({ where: { clientId: client.id } })).toBe(0);
  });

  it("keeps latest actual calledAt for late notes and preserves newer next-action unless explicitly confirmed", async () => {
    const author = await createSyntheticUser({ label: "late" });
    const client = await createSyntheticClient(author.id);
    const contact = await createSyntheticContact(client.id);

    const newerTime = new Date(Date.now() + 300_000);
    const olderTime = new Date(Date.now() + 120_000);
    const newestTime = new Date(Date.now() + 600_000);

    const first = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 0, {
        calledAt: newerTime.toISOString(),
        nextAction: "Newer decision",
      }),
    );
    callLogIds.add(first.note.id);
    expect(first.status.lateCall).toBe(false);
    expect(first.client.nextAction).toBe("Newer decision");

    const late = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 1, {
        calledAt: olderTime.toISOString(),
        nextAction: "Older overwrite attempt",
      }),
    );
    callLogIds.add(late.note.id);
    expect(late.status.lateCall).toBe(true);
    expect(late.status.nextActionDecision).toBe("preserved");
    expect(late.client.nextAction).toBe("Newer decision");
    expect(late.client.nextActionAt).toBe(first.client.nextActionAt);
    // lastContactedAt is the latest actual calledAt, never the late note's calledAt or creation time.
    expect(late.client.lastContactedAt).toBe(newerTime.toISOString());
    const afterLate = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(afterLate.lastContactedAt?.toISOString()).toBe(newerTime.toISOString());
    expect(afterLate.nextAction).toBe("Newer decision");

    const confirmed = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 2, {
        calledAt: olderTime.toISOString(),
        nextAction: "Confirmed override",
        confirmNextActionOverride: true,
      }),
    );
    callLogIds.add(confirmed.note.id);
    expect(confirmed.status.nextActionDecision).toBe("override_confirmed");
    expect(confirmed.client.nextAction).toBe("Confirmed override");
    expect(confirmed.client.lastContactedAt).toBe(newerTime.toISOString());

    // A genuinely newest call still applies and advances lastContactedAt.
    const newest = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 3, {
        calledAt: newestTime.toISOString(),
        nextAction: "Latest decision",
      }),
    );
    callLogIds.add(newest.note.id);
    expect(newest.status.lateCall).toBe(false);
    expect(newest.status.nextActionDecision).toBe("applied");
    expect(newest.client.nextAction).toBe("Latest decision");
    expect(newest.client.lastContactedAt).toBe(newestTime.toISOString());
  });

  it("rejects stale client versions cleanly without orphan notes", async () => {
    const author = await createSyntheticUser({ label: "stale" });
    const client = await createSyntheticClient(author.id);
    const contact = await createSyntheticContact(client.id);

    const first = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 0),
    );
    callLogIds.add(first.note.id);

    const error = await expectCallError(
      publishCallNote(
        prisma,
        { userId: author.id },
        validPublishInput(client.id, contact.id, 0, {
          calledAt: new Date(Date.now() + 90_000).toISOString(),
        }),
      ),
      409,
      "STALE_VERSION",
    );
    expect(error.details).toEqual({ currentVersion: 1 });

    const stored = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
    expect(stored.version).toBe(1);
    expect(await prisma.callLog.count({ where: { clientId: client.id } })).toBe(1);
  });

  it("keeps drafts private to the authenticated author and out of the shared timeline", async () => {
    const authorA = await createSyntheticUser({ label: "draft-a" });
    const authorB = await createSyntheticUser({ label: "draft-b" });
    const client = await createSyntheticClient(authorA.id);

    const saved = await upsertCallDraft(
      prisma,
      { userId: authorA.id },
      {
        clientId: client.id,
        payload: { outcome: "NO_ANSWER", discussion: "private draft notes", needsTeamInput: true },
      },
    );
    expect(saved.draft?.clientId).toBe(client.id);

    // Other admin cannot see author A's draft.
    expect((await getCallDraft(prisma, { userId: authorB.id }, client.id)).draft).toBeNull();
    // No shared note exists yet.
    const notes = await listCallNotes(prisma, { userId: authorB.id }, { clientId: client.id, page: 1, pageSize: 20 });
    expect(notes.total).toBe(0);

    // Upsert updates same draft row.
    const draftRows = await prisma.callDraft.findMany({ where: { clientId: client.id } });
    expect(draftRows).toHaveLength(1);
    expect(draftRows[0]?.authorId).toBe(authorA.id);

    // Draft with invalid contact is rejected.
    await expectCallError(
      upsertCallDraft(prisma, { userId: authorA.id }, { clientId: client.id, payload: { contactId: "missing-contact" } }),
      400,
      "INVALID_CONTACT",
    );

    // Discard removes only own draft.
    const discarded = await discardCallDraft(prisma, { userId: authorA.id }, { clientId: client.id });
    expect(discarded.discarded).toBe(true);
    expect((await getCallDraft(prisma, { userId: authorA.id }, client.id)).draft).toBeNull();

    // Publishing removes the author's draft and publishes to the shared timeline.
    await upsertCallDraft(prisma, { userId: authorA.id }, { clientId: client.id, payload: { discussion: "again" } });
    const contact = await createSyntheticContact(client.id);
    const published = await publishCallNote(
      prisma,
      { userId: authorA.id },
      validPublishInput(client.id, contact.id, 0),
    );
    callLogIds.add(published.note.id);
    expect((await getCallDraft(prisma, { userId: authorA.id }, client.id)).draft).toBeNull();
    const shared = await listCallNotes(prisma, { userId: authorB.id }, { clientId: client.id, page: 1, pageSize: 20 });
    expect(shared.total).toBe(1);
    expect(shared.items[0]?.id).toBe(published.note.id);
  });

  it("tracks read markers per reader with unseen view and mark-unread support", async () => {
    const author = await createSyntheticUser({ label: "read-a" });
    const reader = await createSyntheticUser({ label: "read-b" });
    const client = await createSyntheticClient(author.id);
    const contact = await createSyntheticContact(client.id);
    const published = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 0),
    );
    const noteId = published.note.id;
    callLogIds.add(noteId);

    const authorList = await listCallNotes(prisma, { userId: author.id }, { clientId: client.id, page: 1, pageSize: 20 });
    expect(authorList.unreadCount).toBe(0);
    expect(authorList.items[0]?.isRead).toBe(true);

    const readerList = await listCallNotes(prisma, { userId: reader.id }, { clientId: client.id, page: 1, pageSize: 20 });
    expect(readerList.unreadCount).toBe(1);
    expect(readerList.items[0]?.isRead).toBe(false);
    expect(readerList.items[0]?.readAt).toBeNull();

    const unseen = await listCallNotes(
      prisma,
      { userId: reader.id },
      { clientId: client.id, page: 1, pageSize: 20, unseen: true },
    );
    expect(unseen.total).toBe(1);

    const detail = await getCallNote(prisma, { userId: reader.id }, noteId);
    expect(detail.note.isRead).toBe(false);

    // Viewing alone does not silently mark read; explicit mark-read does.
    const marked = await markCallNoteRead(prisma, { userId: reader.id }, noteId);
    expect(marked.isRead).toBe(true);
    const afterRead = await listCallNotes(prisma, { userId: reader.id }, { clientId: client.id, page: 1, pageSize: 20 });
    expect(afterRead.unreadCount).toBe(0);
    expect(afterRead.items[0]?.isRead).toBe(true);
    expect(
      (await listCallNotes(prisma, { userId: reader.id }, { clientId: client.id, page: 1, pageSize: 20, unseen: true }))
        .total,
    ).toBe(0);

    // Author's marker is unaffected by reader changes.
    const authorAgain = await getCallNote(prisma, { userId: author.id }, noteId);
    expect(authorAgain.note.isRead).toBe(true);

    const unread = await markCallNoteUnread(prisma, { userId: reader.id }, noteId);
    expect(unread.isRead).toBe(false);
    const afterUnread = await listCallNotes(prisma, { userId: reader.id }, { clientId: client.id, page: 1, pageSize: 20 });
    expect(afterUnread.unreadCount).toBe(1);
    expect(afterUnread.items[0]?.isRead).toBe(false);

    // Pagination and polling filter work server-side.
    await new Promise((resolve) => setTimeout(resolve, 15));
    const pollFrom = new Date();
    const second = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 1, {
        calledAt: new Date(Date.now() + 120_000).toISOString(),
      }),
    );
    callLogIds.add(second.note.id);
    const pageOne = await listCallNotes(prisma, { userId: reader.id }, { clientId: client.id, page: 1, pageSize: 1 });
    expect(pageOne.total).toBe(2);
    expect(pageOne.totalPages).toBe(2);
    expect(pageOne.items).toHaveLength(1);
    const polled = await listCallNotes(
      prisma,
      { userId: reader.id },
      {
        clientId: client.id,
        page: 1,
        pageSize: 20,
        updatedSince: pollFrom,
      },
    );
    expect(polled.total).toBe(1);
    expect(polled.items[0]?.id).toBe(second.note.id);
  });

  it("supports shared comments with validated active mentions, safe rendering and redacted audit", async () => {
    const author = await createSyntheticUser({ label: "comment-a", name: "Comment Author" });
    const mentioned = await createSyntheticUser({ label: "comment-b", name: "Mentioned Admin" });
    const inactive = await createSyntheticUser({ label: "comment-inactive", state: "INACTIVE" });
    const client = await createSyntheticClient(author.id);
    const contact = await createSyntheticContact(client.id);
    const published = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 0),
    );
    const noteId = published.note.id;
    callLogIds.add(noteId);

    const created = await createCallComment(prisma, { userId: author.id }, noteId, {
      body: 'Follow up <script>alert("x")</script> with @Mentioned',
      mentionUserIds: [mentioned.id],
    });
    expect(created.comment.mentions).toEqual([{ userId: mentioned.id, name: "Mentioned Admin" }]);
    expect(created.comment.version).toBe(0);
    expect(created.comment.renderedText).toContain("&lt;script&gt;");
    expect(created.comment.renderedText).not.toContain("<script>");
    expect(created.comment.renderedText).toContain("&quot;x&quot;");

    // Mention rows persisted.
    const mentionRows = await prisma.mention.findMany({ where: { commentId: created.comment.id } });
    expect(mentionRows).toHaveLength(1);
    expect(mentionRows[0]?.userId).toBe(mentioned.id);

    // Another active admin sees the comment and mention.
    const listed = await listCallComments(prisma, { userId: mentioned.id }, noteId, { page: 1, pageSize: 50 });
    expect(listed.total).toBe(1);
    expect(listed.items[0]?.body).toBe(created.comment.body);
    expect(listed.items[0]?.mentions[0]?.userId).toBe(mentioned.id);

    // Inactive or unknown mention ids are rejected.
    await expectCallError(
      createCallComment(prisma, { userId: author.id }, noteId, {
        body: "Invalid mention",
        mentionUserIds: [inactive.id],
      }),
      400,
      "INVALID_MENTION",
    );
    await expectCallError(
      createCallComment(prisma, { userId: author.id }, noteId, {
        body: "Unknown mention",
        mentionUserIds: ["missing-user-id"],
      }),
      400,
      "INVALID_MENTION",
    );
    expect(await prisma.comment.count({ where: { callLogId: noteId } })).toBe(1);

    // Audit metadata for the comment excludes the body text.
    const audit = await prisma.activityLog.findFirst({
      where: { entityType: "Comment", entityId: created.comment.id },
    });
    expect(audit?.action).toBe("comment.created");
    const metadata = JSON.stringify(audit?.metadata ?? {});
    expect(metadata).not.toContain("Follow up");
    expect(metadata).not.toContain("script");

    // Soft-deleted comments are excluded from lists.
    await prisma.comment.update({
      where: { id: created.comment.id },
      data: { deletedAt: new Date(), deletedById: author.id },
    });
    const afterDelete = await listCallComments(prisma, { userId: mentioned.id }, noteId, { page: 1, pageSize: 50 });
    expect(afterDelete.total).toBe(0);
  });

  it("excludes deleted clients and descendants from all reads and mutations", async () => {
    const author = await createSyntheticUser({ label: "deleted" });
    const client = await createSyntheticClient(author.id);
    const contact = await createSyntheticContact(client.id);
    const published = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 0),
    );
    const noteId = published.note.id;
    callLogIds.add(noteId);
    await upsertCallDraft(prisma, { userId: author.id }, { clientId: client.id, payload: { discussion: "draft" } });
    await createCallComment(prisma, { userId: author.id }, noteId, { body: "comment before delete" });

    await prisma.client.update({ where: { id: client.id }, data: { deletedAt: new Date(), deletedById: author.id } });

    await expectCallError(
      listCallNotes(prisma, { userId: author.id }, { clientId: client.id, page: 1, pageSize: 20 }),
      404,
      "NOT_FOUND",
    );
    await expectCallError(getCallNote(prisma, { userId: author.id }, noteId), 404, "NOT_FOUND");
    await expectCallError(
      publishCallNote(
        prisma,
        { userId: author.id },
        validPublishInput(client.id, contact.id, 1, {
          calledAt: new Date(Date.now() + 120_000).toISOString(),
        }),
      ),
      404,
      "NOT_FOUND",
    );
    await expectCallError(getCallDraft(prisma, { userId: author.id }, client.id), 404, "NOT_FOUND");
    await expectCallError(
      upsertCallDraft(prisma, { userId: author.id }, { clientId: client.id, payload: { discussion: "x" } }),
      404,
      "NOT_FOUND",
    );
    await expectCallError(
      discardCallDraft(prisma, { userId: author.id }, { clientId: client.id }),
      404,
      "NOT_FOUND",
    );
    await expectCallError(getCallContext(prisma, { userId: author.id }, client.id), 404, "NOT_FOUND");
    await expectCallError(markCallNoteRead(prisma, { userId: author.id }, noteId), 404, "NOT_FOUND");
    await expectCallError(markCallNoteUnread(prisma, { userId: author.id }, noteId), 404, "NOT_FOUND");
    await expectCallError(
      listCallComments(prisma, { userId: author.id }, noteId, { page: 1, pageSize: 50 }),
      404,
      "NOT_FOUND",
    );
    await expectCallError(
      createCallComment(prisma, { userId: author.id }, noteId, { body: "after delete" }),
      404,
      "NOT_FOUND",
    );

    // Soft-deleted notes under an active client are also excluded and cannot be commented on.
    const activeClient = await createSyntheticClient(author.id);
    const activeContact = await createSyntheticContact(activeClient.id);
    const activeNote = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(activeClient.id, activeContact.id, 0),
    );
    callLogIds.add(activeNote.note.id);
    await prisma.callLog.update({
      where: { id: activeNote.note.id },
      data: { deletedAt: new Date(), deletedById: author.id },
    });
    const listAfterNoteDelete = await listCallNotes(
      prisma,
      { userId: author.id },
      { clientId: activeClient.id, page: 1, pageSize: 20 },
    );
    expect(listAfterNoteDelete.total).toBe(0);
    expect(listAfterNoteDelete.unreadCount).toBe(0);
    await expectCallError(
      createCallComment(prisma, { userId: author.id }, activeNote.note.id, { body: "on deleted note" }),
      404,
      "NOT_FOUND",
    );
  });

  it("re-checks active admin membership on every service operation", async () => {
    const owner = await createSyntheticUser({ label: "owner" });
    const inactive = await createSyntheticUser({ label: "revoked", state: "INACTIVE" });
    const client = await createSyntheticClient(owner.id);
    const contact = await createSyntheticContact(client.id);

    for (const operation of [
      () => listCallNotes(prisma, { userId: inactive.id }, { clientId: client.id, page: 1, pageSize: 20 }),
      () => getCallContext(prisma, { userId: inactive.id }, client.id),
      () => publishCallNote(prisma, { userId: inactive.id }, validPublishInput(client.id, contact.id, 0)),
      () => getCallDraft(prisma, { userId: inactive.id }, client.id),
      () => upsertCallDraft(prisma, { userId: inactive.id }, { clientId: client.id, payload: {} }),
    ]) {
      try {
        await operation();
        throw new Error("Expected PermissionError");
      } catch (error) {
        expect(error).toBeInstanceOf(PermissionError);
        expect((error as PermissionError).status).toBe(403);
      }
    }
    expect(await prisma.callLog.count({ where: { clientId: client.id } })).toBe(0);
  });

  it("supports global shared note listing, client relation rows and global/per-client unread counts", async () => {
    const author = await createSyntheticUser({ label: "global-a", name: "Global Author" });
    const reader = await createSyntheticUser({ label: "global-b", name: "Global Reader" });
    const clientOne = await createSyntheticClient(author.id);
    const clientTwo = await createSyntheticClient(author.id);
    const contactOne = await createSyntheticContact(clientOne.id);
    const contactTwo = await createSyntheticContact(clientTwo.id);

    const noteOne = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(clientOne.id, contactOne.id, 0, {
        calledAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    callLogIds.add(noteOne.note.id);
    const noteTwo = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(clientTwo.id, contactTwo.id, 0, {
        calledAt: new Date(Date.now() + 120_000).toISOString(),
      }),
    );
    callLogIds.add(noteTwo.note.id);

    // Global list includes both clients with embedded client relation and global unread count.
    const globalList = await listCallNotes(prisma, { userId: reader.id }, { page: 1, pageSize: 20 });
    expect(globalList.total).toBe(2);
    expect(globalList.unreadCount).toBe(2);
    expect(globalList.items.map((item) => item.id)).toEqual([noteTwo.note.id, noteOne.note.id]);
    expect(globalList.items[0]?.client).toMatchObject({
      id: clientTwo.id,
      brandName: clientTwo.brandName,
      clientCode: clientTwo.clientCode,
      doNotContact: false,
    });
    expect(globalList.items[0]?.isRead).toBe(false);

    // Author sees their own notes as read globally.
    const authorGlobal = await listCallNotes(prisma, { userId: author.id }, { page: 1, pageSize: 20 });
    expect(authorGlobal.unreadCount).toBe(0);
    expect(authorGlobal.items.every((item) => item.isRead)).toBe(true);

    // Scoped list only counts that client's unread notes.
    const scopedOne = await listCallNotes(
      prisma,
      { userId: reader.id },
      { clientId: clientOne.id, page: 1, pageSize: 20 },
    );
    expect(scopedOne.total).toBe(1);
    expect(scopedOne.unreadCount).toBe(1);
    expect(scopedOne.items[0]?.client.id).toBe(clientOne.id);

    // Unseen global view filters to unread notes only.
    await markCallNoteRead(prisma, { userId: reader.id }, noteTwo.note.id);
    const unseenGlobal = await listCallNotes(
      prisma,
      { userId: reader.id },
      { unseen: true, page: 1, pageSize: 20 },
    );
    expect(unseenGlobal.total).toBe(1);
    expect(unseenGlobal.items[0]?.id).toBe(noteOne.note.id);
    expect(unseenGlobal.unreadCount).toBe(1);

    // Soft-deleted client notes are excluded from global listings and counts.
    await prisma.client.update({
      where: { id: clientOne.id },
      data: { deletedAt: new Date(), deletedById: author.id },
    });
    const afterDelete = await listCallNotes(prisma, { userId: reader.id }, { page: 1, pageSize: 20 });
    expect(afterDelete.total).toBe(1);
    expect(afterDelete.unreadCount).toBe(0);
    expect(afterDelete.items.every((item) => item.client.id !== clientOne.id)).toBe(true);
    // Explicitly scoped list on a deleted client stays hidden.
    await expectCallError(
      listCallNotes(prisma, { userId: reader.id }, { clientId: clientOne.id, page: 1, pageSize: 20 }),
      404,
      "NOT_FOUND",
    );
  });

  it("makes concurrent mark-read idempotent with one row and the first readAt preserved", async () => {
    const author = await createSyntheticUser({ label: "concurrent-a" });
    const reader = await createSyntheticUser({ label: "concurrent-b" });
    const client = await createSyntheticClient(author.id);
    const contact = await createSyntheticContact(client.id);
    const published = await publishCallNote(
      prisma,
      { userId: author.id },
      validPublishInput(client.id, contact.id, 0),
    );
    const noteId = published.note.id;
    callLogIds.add(noteId);

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        markCallNoteRead(prisma, { userId: reader.id }, noteId, { now: new Date() }),
      ),
    );
    expect(results.every((result) => result.isRead)).toBe(true);
    const rows = await prisma.noteRead.findMany({ where: { callLogId: noteId, userId: reader.id } });
    expect(rows).toHaveLength(1);
    const firstReadAt = rows[0]!.readAt.toISOString();
    expect(results.every((result) => result.readAt === firstReadAt)).toBe(true);

    // A later explicit mark preserves the original first read timestamp.
    const later = await markCallNoteRead(prisma, { userId: reader.id }, noteId, {
      now: new Date(Date.now() + 60_000),
    });
    expect(later.readAt).toBe(firstReadAt);
    expect(
      await prisma.noteRead.count({ where: { callLogId: noteId, userId: reader.id } }),
    ).toBe(1);
  });

  it("round-trips draft date strings through MySQL JSON storage", async () => {
    const author = await createSyntheticUser({ label: "draft-date" });
    const client = await createSyntheticClient(author.id);
    const saved = await upsertCallDraft(
      prisma,
      { userId: author.id },
      {
        clientId: client.id,
        payload: {
          outcome: "CALL_BACK",
          calledAt: "2026-12-27T15:30:00+05:30",
          nextActionAt: "2026-12-28T09:15:00.000Z",
          discussion: "date roundtrip",
        },
      },
    );
    expect(saved.draft?.payload).toMatchObject({
      outcome: "CALL_BACK",
      calledAt: "2026-12-27T10:00:00.000Z",
      nextActionAt: "2026-12-28T09:15:00.000Z",
      discussion: "date roundtrip",
    });
    const fetched = await getCallDraft(prisma, { userId: author.id }, client.id);
    const payload = fetched.draft?.payload as Record<string, unknown>;
    expect(typeof payload.calledAt).toBe("string");
    expect(typeof payload.nextActionAt).toBe("string");
    expect(payload.calledAt).toBe("2026-12-27T10:00:00.000Z");
    expect(payload.nextActionAt).toBe("2026-12-28T09:15:00.000Z");
    const raw = await prisma.callDraft.findFirstOrThrow({ where: { clientId: client.id } });
    expect(raw.payload).toMatchObject({
      calledAt: "2026-12-27T10:00:00.000Z",
      nextActionAt: "2026-12-28T09:15:00.000Z",
    });
  });

  it("lists active admin members and resolves the viewer timezone for UI prefill and mentions", async () => {
    const active = await createSyntheticUser({ label: "member-active", name: "Active Member" });
    const inactive = await createSyntheticUser({ label: "member-inactive", name: "Inactive Member", state: "INACTIVE" });
    await prisma.user.update({ where: { id: active.id }, data: { timezone: "America/New_York" } });
    const result = await listCallMembers(prisma, { userId: active.id });
    expect(result.viewer).toEqual({ id: active.id, name: "Active Member", timezone: "America/New_York" });
    expect(result.members.some((member) => member.id === active.id)).toBe(true);
    expect(result.members.some((member) => member.id === inactive.id)).toBe(false);
    expect(result.members.every((member) => typeof member.name === "string")).toBe(true);
  });
});
