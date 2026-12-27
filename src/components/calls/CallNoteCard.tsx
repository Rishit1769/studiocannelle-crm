import Link from "next/link";
import { formatInTimeZone, outcomeLabel, outcomeStyle, stageLabel } from "./format";
import type { CallNote } from "./types";

export function OutcomeBadge({ outcome }: { outcome: CallNote["outcome"] }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${outcomeStyle(outcome)}`}
    >
      {outcomeLabel(outcome)}
    </span>
  );
}

export function ReadStatus({ isRead }: { isRead: boolean }) {
  return (
    <span
      className={
        isRead
          ? "inline-flex items-center rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
          : "inline-flex items-center rounded-full border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300"
      }
    >
      {isRead ? "Read" : "Unread"}
    </span>
  );
}

export function TeamInputBadge() {
  return (
    <span className="inline-flex items-center rounded-full border border-sky-500/50 bg-sky-500/10 px-2 py-0.5 text-xs font-medium text-sky-800 dark:text-sky-300">
      Needs team input
    </span>
  );
}

export function CallNoteCard({
  note,
  timeZone,
  showClient = true,
}: {
  note: CallNote;
  timeZone: string;
  showClient?: boolean;
}) {
  return (
    <article
      className={`rounded-lg border p-4 transition-colors ${
        note.isRead ? "bg-card" : "border-amber-500/40 bg-amber-500/5"
      }`}
      aria-label={`Call note for ${note.client.brandName}, ${outcomeLabel(note.outcome)}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          {showClient ? (
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/calls/${note.id}`}
                className="text-base font-semibold underline-offset-4 hover:underline"
              >
                {note.client.brandName}
              </Link>
              <span className="font-mono text-xs text-muted-foreground">
                {note.client.clientCode}
              </span>
            </div>
          ) : (
            <Link
              href={`/calls/${note.id}`}
              className="text-base font-semibold underline-offset-4 hover:underline"
            >
              {outcomeLabel(note.outcome)} call
            </Link>
          )}
          <p className="text-sm text-muted-foreground">
            {note.contact.name}
            {note.contact.title ? ` · ${note.contact.title}` : ""} · Logged by {note.author.name}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <OutcomeBadge outcome={note.outcome} />
          <ReadStatus isRead={note.isRead} />
          {note.needsTeamInput ? <TeamInputBadge /> : null}
        </div>
      </div>

      <dl className="mt-3 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
        <div>
          <dt className="inline text-muted-foreground">Called: </dt>
          <dd className="inline">{formatInTimeZone(note.calledAt, timeZone)}</dd>
        </div>
        {showClient ? (
          <div>
            <dt className="inline text-muted-foreground">Stage: </dt>
            <dd className="inline">{stageLabel(note.client.stage)}</dd>
          </div>
        ) : null}
        {note.nextAction ? (
          <div className="sm:col-span-2">
            <dt className="inline text-muted-foreground">Next action: </dt>
            <dd className="inline">
              {note.nextAction}
              {note.nextActionAt ? ` · ${formatInTimeZone(note.nextActionAt, timeZone)}` : ""}
            </dd>
          </div>
        ) : null}
      </dl>

      {note.discussion ? (
        <p className="mt-3 line-clamp-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">
          {note.discussion}
        </p>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">No discussion recorded.</p>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">
          {note.commentCount === 0
            ? "No comments"
            : `${note.commentCount} comment${note.commentCount === 1 ? "" : "s"}`}
        </span>
        <Link
          href={`/calls/${note.id}`}
          className="inline-flex min-h-9 items-center rounded-md border px-3 py-1.5 font-medium underline-offset-4 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          View note
        </Link>
      </div>
    </article>
  );
}
