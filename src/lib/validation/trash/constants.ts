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
  "Attachments cannot be permanently deleted yet because private-object deletion is not implemented. Soft deletion remains available until the 30-day window ends.";

export const CLIENT_ATTACHMENT_PERMANENT_DELETE_WARNING =
  "This client has attachment records. Permanent deletion is blocked until private-object deletion is implemented.";

export const CONTACT_CALL_DEPENDENCY_WARNING =
  "This contact has dependent call logs. Remove or resolve those dependencies before permanent deletion.";

export const EXPIRED_RESTORE_WARNING =
  "The 30-day restore window has ended. This record can no longer be restored but may still be permanently deleted.";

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

export function trashRestorableUntil(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + TRASH_RETENTION_DAYS_MS);
}

/**
 * A record is restorable while `now` is at or before the end of its 30-day
 * window. Anything strictly after the boundary is expired.
 */
export function isWithinTrashRetention(deletedAt: Date, now: Date): boolean {
  return now.getTime() <= trashRestorableUntil(deletedAt).getTime();
}
