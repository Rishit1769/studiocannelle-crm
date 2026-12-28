"use client";

import { Button } from "@/components/ui/button";
import Link from "next/link";
import { CallNoteCard } from "./CallNoteCard";
import { DEFAULT_CALL_TIMEZONE, resolveTimeZone } from "./format";
import { usePolling } from "./usePolling";
import type { CallMembers, CallNoteList } from "./types";

/**
 * Reusable client-scoped call notes panel for the client detail view. Polls
 * the shared notes endpoint (approved fallback until push invalidation lands)
 * without marking notes read.
 */
export function CallNotesPanel({
  clientId,
  doNotContact = false,
  limit = 5,
  title = "Call notes",
}: {
  clientId: string;
  doNotContact?: boolean;
  limit?: number;
  title?: string;
}) {
  const membersPoll = usePolling<CallMembers>("/api/calls/members", { intervalMs: 30000 });
  const timeZone = resolveTimeZone(membersPoll.data?.viewer.timezone ?? DEFAULT_CALL_TIMEZONE);
  const url = `/api/calls?clientId=${encodeURIComponent(clientId)}&page=1&pageSize=${limit}`;
  const notes = usePolling<CallNoteList>(url, { intervalMs: 4000, realtime: true });

  return (
    <section aria-label={title} className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          {notes.data ? (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {notes.data.unreadCount} unread · {notes.data.total} total
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {doNotContact ? (
            <span className="inline-flex min-h-9 items-center rounded-md border border-destructive/40 px-3 py-1.5 text-sm font-medium text-destructive">
              Do not contact — call logging blocked
            </span>
          ) : (
            <Link
              href={`/calls/new?clientId=${encodeURIComponent(clientId)}`}
              className="inline-flex min-h-9 items-center rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              Log a call
            </Link>
          )}
          <Link
            href={`/calls?clientId=${encodeURIComponent(clientId)}`}
            className="inline-flex min-h-9 items-center rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted"
          >
            View all
          </Link>
        </div>
      </div>

      {notes.stopped ? (
        <p role="alert" className="rounded-md border border-red-500/40 p-3 text-sm">
          {notes.error ?? "Your session is no longer active."}
        </p>
      ) : null}

      {notes.loading ? (
        <div className="space-y-2" aria-busy="true">
          <div className="h-20 animate-pulse rounded-lg border bg-muted/50" />
          <p className="text-sm text-muted-foreground" role="status">
            Loading call notes…
          </p>
        </div>
      ) : notes.stopped ? null : notes.error && !notes.data ? (
        <div role="alert" className="rounded-md border border-red-500/40 p-3 text-sm">
          <p>{notes.error}</p>
          <Button variant="outline" size="none"
            type="button"
            onClick={notes.refresh}
            className="mt-2 min-h-9 rounded-md border px-3 py-1.5 font-medium hover:bg-muted"
          >
            Retry
          </Button>
        </div>
      ) : notes.data && notes.data.items.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
          No call notes for this client yet.
        </p>
      ) : notes.data ? (
        <>
          {notes.error ? (
            <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
              {notes.error}
            </p>
          ) : null}
          <ul className="space-y-2">
            {notes.data.items.map((note) => (
              <li key={note.id}>
                <CallNoteCard note={note} timeZone={timeZone} showClient={false} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
