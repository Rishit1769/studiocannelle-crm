"use client";

import { retentionDays } from "@/lib/workspace-general";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiMutation, describeApiError } from "./api";
import { CallSummary } from "./CallSummary";
import { CallRecorder } from "./CallRecorder";
import { OutcomeBadge, ReadStatus, TeamInputBadge } from "./CallNoteCard";
import {
  DEFAULT_CALL_TIMEZONE,
  formatInTimeZone,
  outcomeLabel,
  resolveTimeZone,
  stageLabel,
} from "./format";
import { usePolling } from "./usePolling";
import type { CallComment, CallCommentList, CallMembers, CallNote } from "./types";

function Field({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="space-y-1">
      <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="whitespace-pre-wrap break-words text-sm">{value}</dd>
    </div>
  );
}

export function CallNoteDetailClient({ noteId }: { noteId: string }) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [commentBody, setCommentBody] = useState("");
  const [selectedMentions, setSelectedMentions] = useState<string[]>([]);
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [commentNotice, setCommentNotice] = useState<string | null>(null);
  const [noteTrashed, setNoteTrashed] = useState(false);
  const [noteTrashBusy, setNoteTrashBusy] = useState(false);
  const [noteTrashError, setNoteTrashError] = useState<string | null>(null);
  const [commentTrashBusyId, setCommentTrashBusyId] = useState<string | null>(null);
  const [commentTrashError, setCommentTrashError] = useState<string | null>(null);
  const autoMarkAttemptedRef = useRef(false);
  const explicitUnreadRef = useRef(false);

  const notePoll = usePolling<{ note: CallNote }>(`/api/calls/${encodeURIComponent(noteId)}`, {
    intervalMs: 4000,
    enabled: !noteTrashed,
    realtime: true,
  });
  const commentsPoll = usePolling<CallCommentList>(
    `/api/calls/${encodeURIComponent(noteId)}/comments?page=1&pageSize=50`,
    { intervalMs: 4000, enabled: !noteTrashed, realtime: true },
  );
  const membersPoll = usePolling<CallMembers>("/api/calls/members", { intervalMs: 30000 });

  const timeZone = resolveTimeZone(membersPoll.data?.viewer.timezone ?? DEFAULT_CALL_TIMEZONE);
  const note = notePoll.data?.note ?? null;

  // A note becomes read only for the authenticated viewer once the visible
  // detail view loads successfully. Lists and previews never call this. An
  // explicit mark-unread suppresses auto-marking for this mount; a new mount
  // (revisiting the detail page) marks read again.
  const refreshNote = notePoll.refresh;
  useEffect(() => {
    if (!note || note.isRead || noteTrashed) return;
    if (autoMarkAttemptedRef.current || explicitUnreadRef.current) return;
    let cancelled = false;
    const attempt = () => {
      if (cancelled || autoMarkAttemptedRef.current || explicitUnreadRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      autoMarkAttemptedRef.current = true;
      void apiMutation(`/api/calls/${encodeURIComponent(noteId)}/read`, "POST", {})
        .then(() => {
          if (!cancelled) refreshNote();
        })
        .catch((error) => {
          if (!cancelled) setActionError(describeApiError(error));
        });
    };
    attempt();
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      document.addEventListener("visibilitychange", attempt);
      return () => {
        cancelled = true;
        document.removeEventListener("visibilitychange", attempt);
      };
    }
    return () => {
      cancelled = true;
    };
  }, [note, noteId, refreshNote, noteTrashed]);

  const toggleMention = (memberId: string, name: string) => {
    setSelectedMentions((current) => {
      if (current.includes(memberId)) return current.filter((id) => id !== memberId);
      return [...current, memberId];
    });
    if (!selectedMentions.includes(memberId)) {
      setCommentBody((current) => `${current}${current && !current.endsWith(" ") ? " " : ""}@${name} `);
    }
  };

  const submitComment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!commentBody.trim() || commentBusy) return;
    setCommentBusy(true);
    setCommentError(null);
    setCommentNotice(null);
    try {
      await apiMutation(`/api/calls/${encodeURIComponent(noteId)}/comments`, "POST", {
        body: commentBody,
        mentionUserIds: selectedMentions,
      });
      setCommentBody("");
      setSelectedMentions([]);
      setCommentNotice("Comment posted.");
      commentsPoll.refresh();
      notePoll.refresh();
    } catch (error) {
      setCommentError(describeApiError(error));
    } finally {
      setCommentBusy(false);
    }
  };

  const setReadState = async (read: boolean) => {
    if (actionBusy) return;
    if (!read) {
      explicitUnreadRef.current = true;
      autoMarkAttemptedRef.current = true;
    }
    setActionBusy(true);
    setActionError(null);
    try {
      await apiMutation(
        `/api/calls/${encodeURIComponent(noteId)}/read`,
        read ? "POST" : "DELETE",
        {},
      );
      notePoll.refresh();
    } catch (error) {
      if (!read) explicitUnreadRef.current = false;
      setActionError(describeApiError(error));
    } finally {
      setActionBusy(false);
    }
  };

  const moveNoteToTrash = async () => {
    if (!note || noteTrashBusy || noteTrashed) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Move this call note to Trash? It can be restored within ${retentionDays()} days.`)
    ) {
      return;
    }
    setNoteTrashBusy(true);
    setNoteTrashError(null);
    try {
      await apiMutation("/api/trash/soft-delete", "POST", {
        entityType: "CallLog",
        entityId: note.id,
        expectedVersion: note.version,
      });
      setNoteTrashed(true);
      setActionError(null);
    } catch (error) {
      setNoteTrashError(describeApiError(error));
    } finally {
      setNoteTrashBusy(false);
    }
  };

  const moveCommentToTrash = async (comment: CallComment) => {
    if (commentTrashBusyId) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Move this comment to Trash? It can be restored within ${retentionDays()} days.`)
    ) {
      return;
    }
    setCommentTrashBusyId(comment.id);
    setCommentTrashError(null);
    setCommentNotice(null);
    try {
      await apiMutation("/api/trash/soft-delete", "POST", {
        entityType: "Comment",
        entityId: comment.id,
        expectedVersion: comment.version,
      });
      setCommentNotice("Comment moved to Trash.");
      commentsPoll.refresh();
      notePoll.refresh();
    } catch (error) {
      setCommentTrashError(describeApiError(error));
    } finally {
      setCommentTrashBusyId(null);
    }
  };

  const members = membersPoll.data?.members ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/calls" className="text-sm font-medium underline underline-offset-4">
          Back to call notes
        </Link>
        {note ? (
          <Link
            href={`/calls?clientId=${encodeURIComponent(note.clientId)}`}
            className="text-sm font-medium underline underline-offset-4"
          >
            All notes for {note.client.brandName}
          </Link>
        ) : null}
      </div>

      {notePoll.stopped ? (
        <div role="alert" className="rounded-lg border border-red-500/40 p-4 text-sm">
          <p>{notePoll.error ?? "Your session is no longer active."}</p>
          {notePoll.authStopped ? (
            <Link href="/sign-in" className="mt-2 inline-block font-medium underline underline-offset-4">
              Go to sign in
            </Link>
          ) : (
            <Link href="/calls" className="mt-2 inline-block font-medium underline underline-offset-4">
              Back to call notes
            </Link>
          )}
        </div>
      ) : null}

      {noteTrashed ? (
        <div role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-4 text-sm">
          <p>Call note moved to Trash. It can be restored within {retentionDays()} days.</p>
          <Link href="/calls" className="mt-2 inline-block font-medium underline underline-offset-4">
            Back to call notes
          </Link>
        </div>
      ) : null}
      {noteTrashError ? (
        <div role="alert" className="rounded-lg border border-red-500/40 p-4 text-sm">
          <p>{noteTrashError}</p>
        </div>
      ) : null}

      {notePoll.loading ? (
        <div className="space-y-3" aria-busy="true">
          <div className="h-10 w-1/2 animate-pulse rounded bg-muted" />
          <div className="h-48 animate-pulse rounded-lg border bg-muted/50" />
          <p className="text-sm text-muted-foreground" role="status">
            Loading call note…
          </p>
        </div>
      ) : notePoll.stopped ? null : notePoll.error && !note ? (
        <div role="alert" className="rounded-lg border border-red-500/40 p-4 text-sm">
          <p>{notePoll.error}</p>
          <Button variant="outline" size="none"
            type="button"
            onClick={notePoll.refresh}
            className="mt-3 inline-flex min-h-10 items-center rounded-md border px-3 py-1.5 font-medium hover:bg-muted"
          >
            Retry
          </Button>
        </div>
      ) : note ? (
        <>
          {notePoll.error ? (
            <p role="status" className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
              {notePoll.error}
            </p>
          ) : null}
          <article className="space-y-4 rounded-lg border p-4 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-2xl font-semibold tracking-tight">
                    {note.client.brandName}
                  </h1>
                  <span className="font-mono text-xs text-muted-foreground">
                    {note.client.clientCode}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {note.contact.name}
                  {note.contact.title ? ` · ${note.contact.title}` : ""} · Logged by{" "}
                  {note.author.name} · {stageLabel(note.client.stage)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <OutcomeBadge outcome={note.outcome} />
                <ReadStatus isRead={note.isRead} />
                {note.needsTeamInput ? <TeamInputBadge /> : null}
              </div>
            </div>

            <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p>
                  <span className="text-muted-foreground">Called: </span>
                  {formatInTimeZone(note.calledAt, timeZone)}
                </p>
                <p className="text-xs text-muted-foreground">
                  Stored UTC: {note.calledAt}
                  {note.readAt ? ` · First read ${formatInTimeZone(note.readAt, timeZone)}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {!noteTrashed && note.isRead ? (
                  <Button variant="outline" size="none"
                    type="button"
                    onClick={() => void setReadState(false)}
                    disabled={actionBusy}
                    className="min-h-10 rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-60"
                  >
                    {actionBusy ? "Updating…" : "Mark unread"}
                  </Button>
                ) : !noteTrashed ? (
                  <Button size="none"
                    type="button"
                    onClick={() => void setReadState(true)}
                    disabled={actionBusy}
                    className="min-h-10 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-60"
                  >
                    {actionBusy ? "Updating…" : "Mark as read"}
                  </Button>
                ) : null}
                {!noteTrashed ? (
                  <Button variant="outline" size="none"
                    type="button"
                    onClick={() => void moveNoteToTrash()}
                    disabled={noteTrashBusy}
                    className="min-h-10 rounded-md border border-red-500/40 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-500/5 disabled:opacity-60 dark:text-red-300"
                  >
                    {noteTrashBusy ? "Moving to Trash…" : "Move to Trash"}
                  </Button>
                ) : null}
              </div>
            </div>
            {actionError ? (
              <div role="alert" className="rounded-md border border-red-500/40 p-3 text-sm">
                <p>{actionError}</p>
                <Button variant="outline" size="none"
                  type="button"
                  onClick={() => setActionError(null)}
                  className="mt-2 min-h-9 rounded-md border px-3 py-1.5 font-medium hover:bg-muted"
                >
                  Dismiss
                </Button>
              </div>
            ) : null}

            <dl className="grid gap-4 sm:grid-cols-2">
              <Field label="Discussion" value={note.discussion ?? "No discussion recorded."} />
              <Field label="Business information" value={note.businessInfo} />
              <Field label="Customer's stated needs" value={note.needs} />
              <Field label="Budget and timeline" value={note.budgetTimeline} />
              <Field label="Objections / concerns" value={note.objections} />
              <div className="space-y-1">
                <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  Next action
                </dt>
                <dd className="whitespace-pre-wrap break-words text-sm">
                  {note.nextAction ?? "No next action recorded."}
                  {note.nextActionAt ? (
                    <span className="block text-muted-foreground">
                      Due {formatInTimeZone(note.nextActionAt, timeZone)}
                    </span>
                  ) : null}
                </dd>
              </div>
              <div className="space-y-1">
                <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  Needs team input
                </dt>
                <dd className="text-sm">{note.needsTeamInput ? "Yes" : "No"}</dd>
              </div>
            </dl>
          </article>

          <CallSummary noteId={noteId} />
          <CallRecorder clientId={note.clientId} callLogId={note.id} />

          <section aria-label="Comments" className="space-y-4 rounded-lg border p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold tracking-tight">Comments</h2>
              <span className="text-sm text-muted-foreground">
                {commentsPoll.data
                  ? `${commentsPoll.data.total} comment${commentsPoll.data.total === 1 ? "" : "s"}`
                  : "Loading comments…"}
              </span>
            </div>

            {commentsPoll.stopped ? (
              <p role="alert" className="rounded-md border border-red-500/40 p-3 text-sm">
                {commentsPoll.error ?? "Your session is no longer active."}
              </p>
            ) : null}

            {commentTrashError ? (
              <div role="alert" className="rounded-md border border-red-500/40 p-3 text-sm">
                <p>{commentTrashError}</p>
              </div>
            ) : null}
            {commentNotice ? (
              <p role="status" className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-3 text-sm">
                {commentNotice}
              </p>
            ) : null}

            {commentsPoll.loading ? (
              <div className="space-y-2" aria-busy="true">
                <div className="h-16 animate-pulse rounded bg-muted/50" />
                <p className="text-sm text-muted-foreground" role="status">
                  Loading comments…
                </p>
              </div>
            ) : commentsPoll.error && !commentsPoll.data ? (
              <div role="alert" className="rounded-md border border-red-500/40 p-3 text-sm">
                <p>{commentsPoll.error}</p>
                <Button variant="outline" size="none"
                  type="button"
                  onClick={commentsPoll.refresh}
                  className="mt-2 min-h-9 rounded-md border px-3 py-1.5 font-medium hover:bg-muted"
                >
                  Retry
                </Button>
              </div>
            ) : commentsPoll.data && commentsPoll.data.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">No comments yet. Start the discussion.</p>
            ) : commentsPoll.data ? (
              <ul className="space-y-3" aria-label="Comment list">
                {commentsPoll.data.items.map((comment) => (
                  <li key={comment.id} className="rounded-md border p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="text-sm font-medium">
                        {comment.author.name}{" "}
                        <span className="font-normal text-muted-foreground">
                          · {formatInTimeZone(comment.createdAt, timeZone)}
                        </span>
                      </p>
                      {!noteTrashed ? (
                        <Button variant="outline" size="none"
                          type="button"
                          onClick={() => void moveCommentToTrash(comment)}
                          disabled={commentTrashBusyId === comment.id}
                          className="min-h-9 rounded-md border border-red-500/40 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-500/5 disabled:opacity-60 dark:text-red-300"
                        >
                          {commentTrashBusyId === comment.id ? "Moving to Trash…" : "Move to Trash"}
                        </Button>
                      ) : null}
                    </div>
                    {/* Rendered as React text only; HTML is never interpreted. */}
                    <p className="mt-2 whitespace-pre-wrap break-words text-sm">{comment.body}</p>
                    {comment.mentions.length > 0 ? (
                      <p className="mt-2 text-xs text-muted-foreground">
                        Mentioned:{" "}
                        {comment.mentions.map((mention) => mention.name).join(", ")}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}

            {!noteTrashed ? (
            <form onSubmit={submitComment} className="space-y-3 border-t pt-4">
              <div className="space-y-1">
                <label htmlFor="call-comment-body" className="block text-sm font-medium">
                  Add a comment
                </label>
                <Textarea
                  id="call-comment-body"
                  value={commentBody}
                  onChange={(event) => setCommentBody(event.target.value)}
                  rows={3}
                  maxLength={4000}
                  placeholder="Write a comment. Mention teammates with @Name."
                  className="w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                />
              </div>
              <fieldset>
                <legend className="text-sm font-medium">Mention active members</legend>
                {members.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No active members available.</p>
                ) : (
                  <div className="mt-1 flex flex-wrap gap-2">
                    {members.map((member) => {
                      const selected = selectedMentions.includes(member.id);
                      return (
                        <Button size="none"
                          key={member.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => toggleMention(member.id, member.name)}
                          className={`min-h-9 rounded-full border px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 ${
                            selected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "hover:bg-muted"
                          }`}
                        >
                          @{member.name}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </fieldset>
              {commentError ? (
                <div role="alert" className="rounded-md border border-red-500/40 p-3 text-sm">
                  <p>{commentError}</p>
                  <Button variant="outline" size="none"
                    type="submit"
                    disabled={commentBusy}
                    className="mt-2 min-h-9 rounded-md border px-3 py-1.5 font-medium hover:bg-muted disabled:opacity-60"
                  >
                    Retry comment
                  </Button>
                </div>
              ) : null}
              <Button size="none"
                type="submit"
                disabled={commentBusy || !commentBody.trim()}
                className="inline-flex min-h-10 items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {commentBusy ? "Posting…" : "Post comment"}
              </Button>
            </form>
            ) : null}
          </section>
          <p className="text-xs text-muted-foreground">
            Note and comments refresh automatically while this tab is visible. Outcome:{" "}
            {outcomeLabel(note.outcome)}. Times shown in {timeZone}.
          </p>
        </>
      ) : null}
    </div>
  );
}
