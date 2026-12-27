import { describe, expect, it } from "vitest";
import {
  CONNECTED_CALL_OUTCOMES,
  callDraftPayloadSchema,
  createCommentSchema,
  discardCallDraftSchema,
  listCallNotesQuerySchema,
  listCommentsQuerySchema,
  parseIsoDateTime,
  publishCallNoteSchema,
  renderCommentText,
  upsertCallDraftSchema,
} from "@/lib/validation/calls";
import { POST as postCallNote } from "@/app/api/calls/route";
import { PUT as putDraft } from "@/app/api/calls/drafts/route";
import { POST as postComment } from "@/app/api/calls/[id]/comments/route";

const CALLED_AT = "2026-12-27T10:00:00.000Z";
const NEXT_AT = "2026-12-28T10:00:00.000Z";

function publishPayload(overrides: Record<string, unknown> = {}) {
  return {
    clientId: "client-1",
    contactId: "contact-1",
    expectedClientVersion: 0,
    calledAt: CALLED_AT,
    outcome: "INTERESTED",
    discussion: "Discussed discovery project.",
    nextAction: "Send proposal",
    nextActionAt: NEXT_AT,
    ...overrides,
  };
}

describe("call note validation schemas", () => {
  it("accepts a valid published note and converts dates to UTC instants", () => {
    const parsed = publishCallNoteSchema.parse(
      publishPayload({ calledAt: "2026-12-27T15:30:00+05:30" }),
    );
    expect(parsed.calledAt.toISOString()).toBe("2026-12-27T10:00:00.000Z");
    expect(parsed.nextActionAt?.toISOString()).toBe(NEXT_AT);
    expect(parsed.needsTeamInput).toBeUndefined();
  });

  it("requires discussion unless the outcome is no answer", () => {
    expect(publishCallNoteSchema.safeParse(publishPayload({ discussion: "   " })).success).toBe(
      false,
    );
    expect(publishCallNoteSchema.safeParse(publishPayload({ discussion: null })).success).toBe(
      false,
    );
    const noAnswer = publishCallNoteSchema.safeParse(
      publishPayload({ outcome: "NO_ANSWER", discussion: null }),
    );
    expect(noAnswer.success).toBe(true);
    expect(
      publishCallNoteSchema.safeParse(
        publishPayload({ outcome: "NO_ANSWER", discussion: undefined }),
      ).success,
    ).toBe(true);
  });

  it("requires a valid UTC ISO date-time and known outcome", () => {
    expect(publishCallNoteSchema.safeParse(publishPayload({ calledAt: "2026-12-27" })).success).toBe(
      false,
    );
    expect(
      publishCallNoteSchema.safeParse(publishPayload({ calledAt: "2026-12-27T10:00:00" })).success,
    ).toBe(false);
    expect(publishCallNoteSchema.safeParse(publishPayload({ calledAt: "not-a-date" })).success).toBe(
      false,
    );
    expect(publishCallNoteSchema.safeParse(publishPayload({ outcome: "MAYBE" })).success).toBe(
      false,
    );
    expect(publishCallNoteSchema.safeParse(publishPayload({ outcome: undefined })).success).toBe(
      false,
    );
  });

  it("requires next action and date together and rejects unknown fields", () => {
    expect(
      publishCallNoteSchema.safeParse(publishPayload({ nextActionAt: undefined })).success,
    ).toBe(false);
    expect(publishCallNoteSchema.safeParse(publishPayload({ nextAction: undefined })).success).toBe(
      false,
    );
    expect(
      publishCallNoteSchema.safeParse(
        publishPayload({ nextAction: null, nextActionAt: null }),
      ).success,
    ).toBe(true);
    expect(
      publishCallNoteSchema.safeParse(publishPayload({ stage: "WON" })).success,
    ).toBe(false);
    expect(
      publishCallNoteSchema.safeParse(publishPayload({ expectedClientVersion: -1 })).success,
    ).toBe(false);
  });

  it("rejects impossible calendar dates and times", () => {
    expect(parseIsoDateTime("2026-02-30T10:00:00.000Z")).toBeNull();
    expect(parseIsoDateTime("2026-02-29T10:00:00.000Z")).toBeNull();
    expect(parseIsoDateTime("2028-02-29T10:00:00.000Z")).not.toBeNull();
    expect(parseIsoDateTime("2026-04-31T10:00:00.000Z")).toBeNull();
    expect(parseIsoDateTime("2026-13-01T10:00:00.000Z")).toBeNull();
    expect(parseIsoDateTime("2026-00-10T10:00:00.000Z")).toBeNull();
    expect(parseIsoDateTime("2026-12-27T24:00:00.000Z")).toBeNull();
    expect(parseIsoDateTime("2026-12-27T10:60:00.000Z")).toBeNull();
    expect(parseIsoDateTime("2026-12-27T10:00:60.000Z")).toBeNull();
    expect(parseIsoDateTime("2026-12-27T10:00:00+25:00")).toBeNull();
    expect(parseIsoDateTime("2026-12-27T10:00:00+05:60")).toBeNull();
    expect(publishCallNoteSchema.safeParse(publishPayload({ calledAt: "2026-02-30T10:00:00.000Z" })).success).toBe(false);
    expect(callDraftPayloadSchema.safeParse({ calledAt: "2026-02-30T10:00:00.000Z" }).success).toBe(false);
  });

  it("validates partial private draft payloads", () => {
    expect(callDraftPayloadSchema.parse({}).calledAt).toBeUndefined();
    const parsed = callDraftPayloadSchema.parse({
      outcome: "CALL_BACK",
      calledAt: "2026-12-27T15:30:00+05:30",
      nextActionAt: NEXT_AT,
      discussion: "partial",
    });
    expect(parsed.outcome).toBe("CALL_BACK");
    // Draft dates persist as normalized UTC ISO strings for JSON round-trip.
    expect(typeof parsed.calledAt).toBe("string");
    expect(parsed.calledAt).toBe(CALLED_AT);
    expect(typeof parsed.nextActionAt).toBe("string");
    expect(parsed.nextActionAt).toBe(NEXT_AT);
    expect(callDraftPayloadSchema.safeParse({ calledAt: "bad" }).success).toBe(false);
    expect(callDraftPayloadSchema.safeParse({ outcome: "BOGUS" }).success).toBe(false);
    expect(callDraftPayloadSchema.safeParse({ extra: true }).success).toBe(false);
    expect(upsertCallDraftSchema.safeParse({ clientId: "c1", payload: {} }).success).toBe(true);
    expect(discardCallDraftSchema.safeParse({ clientId: "   " }).success).toBe(false);
  });

  it("parses list query pagination, unseen flag and polling filter", () => {
    const parsed = listCallNotesQuerySchema.parse({
      clientId: "c1",
      unseen: "true",
      updatedSince: CALLED_AT,
    });
    expect(parsed.page).toBe(1);
    expect(parsed.pageSize).toBe(20);
    expect(parsed.unseen).toBe(true);
    expect(parsed.updatedSince?.toISOString()).toBe(CALLED_AT);
    expect(listCallNotesQuerySchema.safeParse({ clientId: "c1", pageSize: "101" }).success).toBe(
      false,
    );
    expect(listCallNotesQuerySchema.safeParse({ clientId: "c1", unseen: "maybe" }).success).toBe(
      false,
    );
    // Global list omits clientId; empty query value is treated as global.
    const global = listCallNotesQuerySchema.parse({});
    expect(global.clientId).toBeUndefined();
    expect(listCallNotesQuerySchema.parse({ clientId: "" }).clientId).toBeUndefined();
    expect(listCallNotesQuerySchema.parse({ unseen: "true" }).unseen).toBe(true);
    expect(listCommentsQuerySchema.parse({}).pageSize).toBe(50);
  });
});

describe("comment validation and safe rendering", () => {
  it("sanitizes control characters, trims and rejects empty or duplicate mentions", () => {
    const parsed = createCommentSchema.parse({
      body: "  Hello\u0007 team <b>there</b>  ",
      mentionUserIds: ["user-a", "user-b"],
    });
    expect(parsed.body).toBe("Hello team <b>there</b>");
    expect(createCommentSchema.safeParse({ body: "   " }).success).toBe(false);
    expect(
      createCommentSchema.safeParse({ body: "x", mentionUserIds: ["user-a", "user-a"] }).success,
    ).toBe(false);
    expect(
      createCommentSchema.safeParse({ body: "x", mentionUserIds: Array.from({ length: 21 }, (_, i) => `u${i}`) })
        .success,
    ).toBe(false);
    expect(createCommentSchema.safeParse({ body: "x", html: "<b>" }).success).toBe(false);
  });

  it("escapes HTML in rendered comment text", () => {
    const rendered = renderCommentText(`<script>alert("x")</script> & 'team'`);
    expect(rendered).not.toContain("<script>");
    expect(rendered).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;team&#39;",
    );
  });

  it("exposes the approved connected outcomes for reporting", () => {
    expect(CONNECTED_CALL_OUTCOMES).toEqual([
      "CALL_BACK",
      "INTERESTED",
      "MEETING_BOOKED",
      "NOT_INTERESTED",
    ]);
  });
});

describe("call route mutation guards", () => {
  it("rejects non-JSON and cross-origin mutations before auth", async () => {
    const textRequest = new Request("http://localhost:3000/api/calls", {
      method: "POST",
      headers: { "content-type": "text/plain", origin: "http://localhost:3000" },
      body: "{}",
    });
    const textResponse = await postCallNote(textRequest);
    expect(textResponse.status).toBe(415);

    const crossOrigin = new Request("http://localhost:3000/api/calls", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: "{}",
    });
    const crossResponse = await postCallNote(crossOrigin);
    expect(crossResponse.status).toBe(403);
    expect(crossResponse.headers.get("cache-control")).toContain("no-store");

    const draftResponse = await putDraft(
      new Request("http://localhost:3000/api/calls/drafts", {
        method: "PUT",
        headers: { "content-type": "application/json", origin: "http://evil.example" },
        body: "{}",
      }),
    );
    expect(draftResponse.status).toBe(403);

    const commentResponse = await postComment(
      new Request("http://localhost:3000/api/calls/note-1/comments", {
        method: "POST",
        headers: { "content-type": "text/plain", origin: "http://localhost:3000" },
        body: "{}",
      }),
      { params: Promise.resolve({ id: "note-1" }) },
    );
    expect(commentResponse.status).toBe(415);
  });

});
