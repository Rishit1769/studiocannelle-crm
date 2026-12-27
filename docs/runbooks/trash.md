# Trash and restoration runbook (Phase 1)

## Model

Soft deletion is tracked per record with each table's existing `deletedAt`,
`deletedById` and `version` columns (no schema changes in this slice).
Supported types: `Client`, `Contact`, `CallLog`, `Comment` and `Attachment`
metadata.

- `Client` is the root parent; `Contact`, `CallLog` and `Attachment` belong to
  a client; `Comment` belongs to a call log.
- A parent tombstone masks every descendant from normal application queries
  while leaving each descendant's own `deletedAt` untouched. That independent
  deletion provenance is preserved across restores.
- Deleting a child records its own `deletedAt`. Restoring a parent re-exposes
  only children whose own `deletedAt` is still `null`; independently deleted
  children remain in Trash with their original deletion timestamp.
- Trash lists a record only when its own `deletedAt` is set. Children hidden
  only by a deleted parent are excluded unless they were independently deleted
  too. Such independent children appear with `parentDeleted: true` and cannot
  be restored until the parent is visible again.
- Child restore also enforces parent visibility and contact integrity:
  - `Contact`, `Attachment` -> parent `Client` must be visible.
  - `CallLog` -> parent `Client` must be visible and its `Contact` must be
    visible and belong to the same client.
  - `Comment` -> parent `CallLog` and its `Client` must be visible.

## Retention

`restorableUntil = deletedAt + 30 days`. Restore is allowed while `now <=
restorableUntil` (inclusive boundary); after that a restore returns `410
RESTORE_EXPIRED`. Expired entries remain listed with `expired: true`,
`restorable: false`, `restoreBlockedReason: "EXPIRED"` and a clear warning so
they can be permanently deleted instead.

Stale versions (`409 STALE_VERSION`) are always rejected against the record's
current version. Records already deleted reject a second soft delete with
`409 ALREADY_DELETED`. Records not in Trash reject restore or permanent
deletion with `409 NOT_DELETED`.

## Lifecycle invariants

Every mutation runs in a single database transaction with its audit entry.
Before starting the transaction, the service resolves the immutable root
`Client` id for the target (directly for `Client`, or via the child/parent
foreign key for descendants). The transaction then locks that `Client` row
with a parameterized `SELECT id FROM Client WHERE id = ? FOR UPDATE` before
any consistent reads of child or parent rows, matching the lock order used by
`createContact`/`publishCallNote`. Child existence, state and version are
re-read while the lock is held, so concurrent child edits or call publication
either serialize or fail cleanly with `409 STALE_VERSION`. Direct service
calls also re-check that the actor is an active `ADMIN` (`PermissionError`
`401`/`403`), alongside the existing route guard.

- Soft delete / restore use `expectedVersion` compare-and-swap
  (`where version = expectedVersion`), increment `version`, and write
  `ActivityLog` metadata without sensitive payloads (no comment bodies,
  discussion notes, contact data or passwords).
- `Client` soft delete and restore preserve lead `nextAction`,
  `nextActionAt`, code and stage fields; `ClientCodeSequence` is never
  touched or rewound.
- Soft-deleting or restoring a primary `Contact` reselects the earliest active
  contact (by `createdAt`, `id`) when the primary is absent/deleted, or clears
  `primaryContactId` when no active contact remains. Client version increments
  and `client.primary_contact_changed` is audited.
- Soft-deleting or restoring a `CallLog` recalculates
  `Client.lastContactedAt` as the newest `calledAt` among non-deleted calls for
  the client. A change updates the client (version increment) and audits
  `client.last_contacted_changed`. Restoring a client also re-checks primary
  contact and `lastContactedAt`, and the restore response returns the actual
  post-recalculation `Client` version even when it incremented more than once.
- Deleting a contact or call while its client is tombstoned is allowed so
  provenance can be recorded; restore still requires the parent visible.

## Permanent deletion

Only a record that is itself soft-deleted can be permanently deleted. The
request must include:

- exact confirmation string `entityType:entityId` (for example
  `Client:clx123`); mismatch -> `400 CONFIRMATION_MISMATCH`;
- `expectedVersion` matching the current row version;
- the active administrator's current password.

Fresh password proof checks the actor row is `ACTIVE` and `ADMIN`, verifies
the PBKDF2 hash with the existing password verifier (capped at the existing
`PASSWORD_MAX_LENGTH`), and is rate-limited via the existing
`consumeRateLimit` store under scope `trash.permanent-delete` (5 attempts per
15 minutes per actor, hashed bucket keys). After PBKDF2 succeeds, the
transaction locks the root `Client` row first and then locks the actor `User`
row, re-checking that the actor is still an active `ADMIN` with the same
password hash and version before any irreversible deletion. Wrong password or
a credential/state change in that window -> `403 INVALID_PASSWORD`; exceeded
limit -> `429 RATE_LIMITED`. Passwords are never logged, audited or returned.

Eligibility and dependency handling:

- `Attachment`: permanent deletion is always rejected with `409
  ATTACHMENT_DELETION_UNAVAILABLE` until a durable private-object deletion
  workflow exists. Soft deletion is still available.
- `Client`: rejected with `409 CLIENT_HAS_ATTACHMENTS` while any attachment
  row (deleted or not) belongs to the client. Otherwise deletion is an
  explicit FK-safe transaction: mentions -> comments -> note reads -> call
  logs -> call drafts -> stage history -> client services -> contacts ->
  client (with `primaryContactId` cleared first) while preserving the code
  sequence. Counts are written to a minimal audit row
  (`action = "trash.permanently_deleted"`, metadata `{ entityType, counts }`).
- `Contact`: rejected with `409 DEPENDENT_CALL_LOGS` when any call log
  references the contact. Primary clear/reselect is handled defensively
  before delete.
- `CallLog`: deleted call logs are removed with safe explicit cascade of
  mentions -> comments -> note reads -> call log. Comments and reads are
  recreated nowhere; counts are audited. `Client.lastContactedAt` is
  recalculated.
- `Comment`: mentions are removed before the comment row; counts audited.

Permanent deletion never removes audit history (`ActivityLog`) or the client
code sequence. Existing audit rows stay; the new purge entry contains only
entity type, id and per-table counts.

## HTTP API contract

All endpoints require an active admin session (`requireRequestAdmin`) and
return `Cache-Control: no-store`. Mutations require same-origin JSON
(`origin` matching host/proto, JSON `Content-Type`) and otherwise return
`403`/`415`.

- `GET /api/trash?type=&page=1&pageSize=20` -> `200`
  `{ items, page, pageSize, total, totalPages }`.
  `pageSize` max 100; `type` is one of the supported entity types.
  Item shape:
  `entityType`, `id`, `label` (safe display label only), `deletedAt`,
  `deletedBy { id, name } | null`, `version`, `restorableUntil`, `expired`,
  `withinRetentionWindow`, `parentDeleted`, `restorable`,
  `restoreBlockedReason` (`"EXPIRED" | "PARENT_DELETED" | null`),
  `restoreWarning`, `permanentDeletion { eligible, blockedReason, warning,
  confirmation }`. Comment bodies, call discussions, storage keys and
  credential fields are never returned.
- `POST /api/trash/soft-delete` body
  `{ entityType, entityId, expectedVersion }` -> `200`
  `{ ok, entityType, entityId, deletedAt, version }`.
- `POST /api/trash/restore` same body -> `200`
  `{ ok, entityType, entityId, version }`.
- `POST /api/trash/permanent-delete` body
  `{ entityType, entityId, expectedVersion, confirmation, password }` -> `200`
  `{ ok, entityType, entityId, counts }`.
- Common errors: `400 INVALID_INPUT` / `CONFIRMATION_MISMATCH`,
  `401 UNAUTHENTICATED`, `403 FORBIDDEN` / `INVALID_PASSWORD`,
  `404 NOT_FOUND`, `409 STALE_VERSION` / `NOT_DELETED` / `ALREADY_DELETED` /
  `PARENT_DELETED` / dependency codes, `410 RESTORE_EXPIRED`,
  `429 RATE_LIMITED`.

Workers integrating client/call mutations should call the same
`softDeleteRecord`/`restoreRecord` service functions instead of writing
`deletedAt` directly, so invariants, CAS and audit stay consistent.

## UI

`/trash` is authenticated by the workspace layout and server-checked with
`requireActiveAdmin`. It lists paginated Trash with type filter, safe labels,
deletion/retention dates and warnings. Restore requires an inline
confirmation and is disabled for expired or parent-blocked entries. Permanent
deletion opens an explicit consequence warning, exact confirmation text input,
password entry and displays server error feedback; blocked dependency reasons
are shown and the action is disabled.

## Verification

Run scoped checks from the repository root:

```bash
pnpm exec tsc --noEmit
pnpm exec eslint src/server/services/trash src/app/api/trash src/lib/validation/trash "src/app/(workspace)/trash" tests/unit/trash-validation.test.ts tests/integration/trash.test.ts
pnpm exec vitest run --config vitest.config.ts tests/unit/trash-validation.test.ts
pnpm exec vitest run --config vitest.integration.config.ts tests/integration/trash.test.ts
```

Integration tests use the isolated loopback `_test` database guard, create
synthetic records only, clean up exactly (including hashed rate-limit
buckets), and never target staging or production.
