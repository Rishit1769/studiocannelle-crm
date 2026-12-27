"use client";

import type { ClientDetail } from "@/server/services/clients";
import { formatDateTime, stageLabel } from "./format";

const ACTIVITY_LABELS: Record<string, string> = {
  "client.created": "created this client",
  "client.updated": "updated client details",
  "client.stage_changed": "changed the stage",
  "client.primary_contact_changed": "changed the primary contact",
  "client.do_not_contact_changed": "changed do-not-contact",
  "client.call_note_applied": "applied a call note follow-up",
  "client.last_contacted_changed": "updated last contacted",
  "client.deleted": "moved the client to Trash",
  "client.restored": "restored the client",
  "contact.created": "added a contact",
  "contact.updated": "updated a contact",
  "contact.deleted": "removed a contact",
  "contact.restored": "restored a contact",
  "call_log.created": "logged a call note",
  "call_log.deleted": "moved a call note to Trash",
  "call_log.restored": "restored a call note",
  "comment.created": "commented on a call note",
  "comment.deleted": "removed a comment",
  "comment.restored": "restored a comment",
  "attachment.created": "uploaded a file",
  "attachment.deleted": "moved a file to Trash",
  "attachment.restored": "restored a file",
  "clients.imported": "imported clients",
  "clients.exported": "exported clients",
};

function activityLabel(action: string): string {
  return ACTIVITY_LABELS[action] ?? action.replace(/[._]/g, " ");
}

function metadataSummary(action: string, metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const record = metadata as Record<string, unknown>;
  if (
    action === "client.stage_changed" &&
    typeof record.fromStage === "string" &&
    typeof record.toStage === "string"
  ) {
    return `${stageLabel(record.fromStage)} → ${stageLabel(record.toStage)}`;
  }
  if (action === "client.do_not_contact_changed" && typeof record.reason === "string") {
    return `${record.doNotContact === true ? "Enabled" : "Removed"} · Reason: ${record.reason}`;
  }
  if (Array.isArray(record.fields)) {
    const fields = record.fields.filter((entry): entry is string => typeof entry === "string");
    if (fields.length > 0) return `Fields: ${fields.join(", ")}`;
  }
  if (typeof record.scope === "string") return `Scope: ${record.scope}`;
  if (typeof record.state === "string") return `State: ${record.state}`;
  if (Array.isArray(record.warningTypes) && record.warningTypes.length > 0) {
    const types = record.warningTypes.filter(
      (entry): entry is string => typeof entry === "string",
    );
    if (types.length > 0) return `Duplicate override: ${types.join(", ")}`;
  }
  return null;
}

export function ClientActivityTab({
  client,
  timeZone,
}: {
  client: ClientDetail;
  timeZone: string;
}) {
  return (
    <div className="space-y-6">
      <section
        aria-labelledby="stage-history-heading"
        className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
      >
        <h2 id="stage-history-heading" className="text-lg font-semibold tracking-tight text-foreground">
          Stage history
        </h2>
        {client.stageHistory.length === 0 ? (
          <p className="text-sm text-muted-foreground">No stage changes recorded yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {client.stageHistory.map((entry) => (
              <li key={entry.id} className="space-y-1 py-2.5 first:pt-0 last:pb-0 text-sm">
                <p className="text-foreground">
                  {entry.fromStage ? `${stageLabel(entry.fromStage)} → ` : "Created as "}
                  <span className="font-medium">{stageLabel(entry.toStage)}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {entry.changedBy.name} · {formatDateTime(entry.changedAt, timeZone)}
                </p>
                {entry.reason ? (
                  <p className="text-xs break-words text-muted-foreground">Reason: {entry.reason}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="activity-log-heading"
        className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
      >
        <h2 id="activity-log-heading" className="text-lg font-semibold tracking-tight text-foreground">
          Activity
        </h2>
        {client.activity.length === 0 ? (
          <p className="text-sm text-muted-foreground">No activity recorded yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {client.activity.map((entry) => {
              const summary = metadataSummary(entry.action, entry.metadata);
              return (
                <li key={entry.id} className="space-y-1 py-2.5 first:pt-0 last:pb-0 text-sm">
                  <p className="text-foreground">
                    <span className="font-medium">{entry.actor?.name ?? "System"}</span>{" "}
                    {activityLabel(entry.action)}
                  </p>
                  {summary ? (
                    <p className="text-xs break-words text-muted-foreground">{summary}</p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(entry.createdAt, timeZone)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
