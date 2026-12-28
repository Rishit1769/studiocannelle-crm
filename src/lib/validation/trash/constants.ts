export const TRASH_ENTITY_TYPES = [
  "Client",
  "Contact",
  "CallLog",
  "Comment",
  "Attachment",
] as const;
export type TrashEntityType = (typeof TRASH_ENTITY_TYPES)[number];

export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_DAYS_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const DEFAULT_TRASH_PAGE_SIZE = 20;
export const MAX_TRASH_PAGE_SIZE = 100;

export const PERMANENT_DELETE_RATE_LIMIT = {
  limit: 5,
  windowMs: 15 * 60 * 1000,
} as const;
export const PERMANENT_DELETE_RATE_LIMIT_SCOPE = "trash.permanent-delete";

export const PERMANENT_DELETE_WARNING =
  "Permanent deletion cannot be undone. The record and any cascaded dependencies are removed from the database; only minimal audit metadata (type, id and counts) is kept.";

export const ATTACHMENT_PERMANENT_DELETE_WARNING =
  "Permanent deletion removes this attachment record and its private stored file. This cannot be undone; only minimal audit metadata (type, id and counts) is kept.";

export const CLIENT_ATTACHMENT_PERMANENT_DELETE_WARNING =
  "This client has attachment records. Permanently delete each attachment from Trash first; the client remains blocked until every attachment has been independently purged with its private stored file.";

export const PURGE_PENDING_RESTORE_WARNING =
  "Permanent deletion was requested for this attachment but the private stored file could not be removed yet. Restore and download are blocked; retry permanent deletion to finish.";

export const CONTACT_CALL_DEPENDENCY_WARNING =
  "This contact has dependent call logs. Remove or resolve those dependencies before permanent deletion.";

export const EXPIRED_RESTORE_WARNING =
  "The restore window has ended. This record can no longer be restored but may still be permanently deleted.";

export const PARENT_DELETED_RESTORE_WARNING =
  "This child record is hidden by a deleted parent. Restore the parent before restoring this record.";

export function isTrashEntityType(value: unknown): value is TrashEntityType {
  return (
    typeof value === "string" &&
    (TRASH_ENTITY_TYPES as readonly string[]).includes(value)
  );
}

export function permanentDeleteConfirmationFor(
  entityType: TrashEntityType,
  entityId: string,
): string {
  return `${entityType}:${entityId}`;
}

export function trashRestorableUntil(deletedAt: Date, days: number = TRASH_RETENTION_DAYS): Date {
  return new Date(deletedAt.getTime() + days * 86_400_000);
}

/**
 * A record is restorable while `now` is at or before the end of its 30-day
 * window. Anything strictly after the boundary is expired.
 */
export function isWithinTrashRetention(deletedAt: Date, now: Date, days: number = TRASH_RETENTION_DAYS): boolean {
  return now.getTime() <= trashRestorableUntil(deletedAt, days).getTime();
}

export const DEFAULT_TRASH_TIMEZONE = "Asia/Kolkata";

export function isValidTrashTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function resolveTrashTimeZone(raw: string | null | undefined): string {
  const candidate = raw?.trim();
  if (candidate && isValidTrashTimeZone(candidate)) return candidate;
  return DEFAULT_TRASH_TIMEZONE;
}

/**
 * Format a Trash timestamp in the signed-in user's selected IANA timezone
 * rather than the browser/runtime default. Invalid values fall back to the
 * approved default `Asia/Kolkata`.
 */
export function formatDateTimeInTimeZone(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const tz = resolveTrashTimeZone(timeZone);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).format(date);
}
