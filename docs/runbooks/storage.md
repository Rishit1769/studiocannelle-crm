# Private attachment storage runbook (Phase 1)

## Model

Attachments are stored in a private Cloudflare R2 bucket. MySQL remains
authoritative for metadata and authorization; the bucket is never public and no
public URL is ever constructed or returned. There is no local-filesystem or
public-URL fallback: if the runtime `ATTACHMENTS` binding is missing or
unusable, attachment operations fail safely (`503 STORAGE_UNAVAILABLE`) before
writing metadata.

Schema additions are additive only:

- `prisma/migrations/20261227000004_attachment_storage_lifecycle`:
  `Attachment.storageState` enum `PENDING | READY | PURGE_PENDING`, default
  `READY` so pre-existing metadata rows keep their prior semantics, plus an
  index on `storageState`.
- `prisma/migrations/20261227000005_attachment_upload_lease`:
  `Attachment.uploadLeaseExpiresAt` nullable timestamp used as the durable
  in-flight upload lease for `PENDING` rows (`NULL` for `READY` and legacy rows).

Allowed uploads are restricted to safe document/image/text types (`PDF`, `PNG`,
`JPEG`, `WebP`, `UTF-8 text/plain`) and at most 10 MiB. Filenames are validated
(trimmed, max 200 characters, no path separators, control characters, CR/LF,
quotes or trailing dot), and file bytes are checked against the declared
MIME signature. Object keys are 256-bit cryptographically random values
generated server-side (`attachments/<64 hex>`); requesters can never supply or
learn an object key. Responses, errors and audit metadata never expose
`storageKey`, credentials or session material.

## Local and environment bindings

`wrangler.jsonc` defines the private R2 binding `ATTACHMENTS` for local
emulation. Local `wrangler dev` / OpenNext preview emulates the bucket under
`.wrangler/state`; no object-storage credentials are required or committed.

- Development/local: `studiocanelle-attachments-local` (emulated locally).
- Staging: a distinct private bucket (for example
  `studiocanelle-attachments-staging`) configured in the staging Worker config.
- Production: a distinct private bucket (for example
  `studiocanelle-attachments-production`) configured in the production Worker
  config.

Never reuse one bucket across environments. Bucket creation, deployment and
production credentials are intentionally out of scope for this repository and
must be done by an authorized operator. The runtime adapter reads
`getCloudflareContext().env.ATTACHMENTS`; no environment variable or fallback
path is used for object storage.

Local emulation limits (documented, not a production guarantee): R2 under
workerd emulates object metadata, streams and delete idempotency on local disk,
but does not reproduce real network latency, eventual consistency, multipart
abort behavior, bucket-level lifecycle rules or production quota/egress
behavior. Real staging smoke testing requires an authorized R2 bucket and must
not be inferred from local unit/integration tests. Tests inject an in-memory
stub only inside the test suite; production code has no stub.

## Attachment lifecycle

1. **Upload start**: validate active `ADMIN` session, same-origin request,
   multipart content type, bounded request bytes (hard 10 MiB + 128 KiB
   multipart envelope ceiling checked before buffering), filename/MIME/size/
   signature validation and upload rate limit (`attachments.upload`, 60 per 10
   minutes per actor, hashed bucket key). Under a `SELECT ... FOR UPDATE` lock
   on the root `Client`, verify the client exists and is not deleted, then
   insert metadata with `storageState = PENDING`, a random object key and a
   15-minute `uploadLeaseExpiresAt` lease protecting the in-flight upload.
2. **Object write**: write the private object to R2 with the validated content
   type. If the write fails, attempt idempotent deletion of the object and, only
   after object removal succeeds, delete the `PENDING` row under the root Client
   lock. If cleanup itself fails, the durable `PENDING` row remains hidden (it
   is never listed or downloadable and blocks parent client permanent deletion)
   instead of leaking an accessible object.
3. **Finalize**: under the root Client lock, verify the parent client is still
   visible and the row is still the same `PENDING` upload, set `READY` and clear
   the lease, increment version and write `attachment.uploaded` audit metadata
   (`clientId`, `mimeType`, `sizeBytes`). If finalization fails (for example the
   parent was concurrently moved to Trash), remove the stored object and then
   the `PENDING` row; if cleanup fails the durable `PENDING` marker stays hidden.
   If finalization outcome is ambiguous, cleanup re-reads durable state under the
   Client lock: a committed `READY` row is never deleted and keeps its object,
   and the upload is returned as recovered success.
4. **Abandoned PENDING recovery**: `POST /api/attachments/[id]/recover`
   (same-origin JSON mutation guard) lets an active admin clean up an
   interrupted `PENDING` intent once its upload lease has expired (or when no
   lease exists on legacy rows). While the lease is still unexpired cleanup
   fails closed with `409 UPLOAD_IN_PROGRESS` so active uploads are guarded.
   Object deletion is idempotent inside the Client-locked cleanup transaction;
   only after it succeeds is the `PENDING` row removed and
   `attachment.pending_cleaned` audited (`{ clientId }`). R2 failure leaves the
   durable `PENDING` row and returns retryable `503 ATTACHMENT_CLEANUP_RETRY`.
5. **List/download**: only `READY`, non-deleted attachments whose parent client
   is visible are listed or downloadable. Authorized downloads stream the object
   with `Cache-Control: no-store`, `Pragma: no-cache`,
   `Content-Disposition: attachment` (ASCII fallback + RFC 5987 UTF-8 filename),
   `X-Content-Type-Options: nosniff`, `Content-Type` from the validated metadata
   and no `storageKey`. Missing, deleted, parent-masked, pending and purge-pending
   attachments all return the same generic `404 NOT_FOUND` before any object is
   read, preventing enumeration.
6. **Soft delete/restore (Trash)**: soft delete sets `deletedAt` and retains the
   private object and `READY` state. Restore re-checks parent visibility and is
   blocked once `storageState = PURGE_PENDING` (and for unfinished `PENDING`
   uploads). `PENDING` and `PURGE_PENDING` attachments cannot be soft deleted.
7. **Permanent deletion**: requires existing Trash explicit confirmation
   (`Attachment:<id>`), `expectedVersion`, fresh password proof and rate limit.
   - Phase 1 transaction (root Client lock + actor User lock with credential
     re-check): verify the row is soft-deleted, version matches, then persist
     `storageState = PURGE_PENDING` **before** any R2 I/O. The row version is not
     incremented on this internal transition so an interrupted purge can be
     retried with the same confirmed request.
   - Phase 2: idempotently delete the private object from R2. On failure the
     durable `PURGE_PENDING` row remains in Trash with restore/download blocked,
     and the request returns `503 ATTACHMENT_PURGE_RETRY` with
     `retryable: true`; retry permanent deletion to finish.
   - Phase 3 transaction: only after the object is confirmed removed, delete the
     metadata row and write minimal audit
     (`trash.permanently_deleted`, `{ entityType: "Attachment", counts: { attachments: 1 } }`).
     A failure here leaves `PURGE_PENDING`; a retry safely deletes the already
     absent object again and finishes metadata removal. No audit or metadata
     deletion happens before object removal.
   - A `Client` with any attachment rows (including pending/purge-pending) stays
     blocked with `409 CLIENT_HAS_ATTACHMENTS` until each attachment is
     independently purged; the parent is never deleted before its dependencies.

Concurrency: upload start/finalize, soft delete/restore, purge phases and client
purge all lock the root `Client` row first in the same order as existing client
and call services, so concurrent parent Trash and child upload/purge serialize
or fail cleanly without orphaning objects or surfacing unfinished files.

## Audit metadata

- `attachment.uploaded`: `{ clientId, mimeType, sizeBytes }`
- `attachment.downloaded`: `{ clientId, mimeType, sizeBytes }`
- `attachment.pending_cleaned`: `{ clientId }`
- `attachment.deleted` / `attachment.restored` (existing Trash entries):
  `{ clientId, source, deletedAt? }`
- `trash.permanently_deleted`: `{ entityType: "Attachment", counts: { attachments: 1 } }`

Audit never contains object keys, file contents, filenames beyond the existing
Trash behavior, passwords, tokens or session data.

## HTTP API contract

All endpoints require an active `ADMIN` session verified per request
(`requireRequestAdmin`) and return `Cache-Control: no-store`.

- `GET /api/attachments?clientId=<id>` -> `200`
  `{ items: [{ id, clientId, name, mimeType, sizeBytes, version, createdAt,
  updatedAt, uploadedBy: { id, name } | null }], total }`. Missing/deleted client
  -> generic `404 NOT_FOUND`. Never returns `storageKey`, `uploadedById` or auth
  fields.
- `POST /api/attachments` (`multipart/form-data`, fields `clientId`, `file`) ->
  `201 { ok: true, attachment: { ...safe item... } }`.
  Requires same-origin `Origin` matching host/proto and safe `Sec-Fetch-Site`
  (`isSameOriginRequest`), **not** a JSON-only guard. Cross-origin/missing origin
  -> `403`; non-multipart -> `415 UNSUPPORTED_MEDIA_TYPE`; unauth -> `401`,
  inactive -> `401` from session verification or `403` from service guard.
  Validation errors: `400 INVALID_FILENAME` / `EMPTY_FILE` / `INVALID_INPUT`,
  `413 FILE_TOO_LARGE` / `PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_FILE_TYPE` /
  `FILE_TYPE_MISMATCH` / `FILE_CONTENT_MISMATCH`, `429 RATE_LIMITED`,
  `409 PARENT_DELETED`, `404 NOT_FOUND`, `503 UPLOAD_FAILED` /
  `STORAGE_UNAVAILABLE`. The multipart media type is compared case-insensitively
  while the raw `Content-Type` header is preserved for parsing so a
  case-sensitive browser-style boundary is not altered.
- `POST /api/attachments/[id]/recover` (same-origin JSON request, `{}`) cleans
  up an abandoned `PENDING` upload once its lease has expired -> `200
  { ok: true, attachmentId, cleaned: true }`. Unexpired lease -> `409
  UPLOAD_IN_PROGRESS`; non-pending -> `409 ATTACHMENT_NOT_PENDING`; R2 delete
  failure -> retryable `503 ATTACHMENT_CLEANUP_RETRY`; missing -> generic `404`.
- `GET /api/attachments/[id]/download` -> `200` private stream with headers
  described above. Missing/deleted/parent-masked/pending/purge-pending -> generic
  `404 NOT_FOUND`; storage missing/failure -> `503 STORAGE_UNAVAILABLE`.
- `POST /api/trash/soft-delete` with `{ entityType: "Attachment", entityId,
  expectedVersion }` moves a ready attachment to Trash (object retained).
- `POST /api/trash/restore` restores it while parent is visible and not
  `PURGE_PENDING` (`409 PURGE_PENDING` once purge is requested).
- `POST /api/trash/permanent-delete` with existing confirmed payload purges the
  attachment and its private object; failures leave durable retryable
  `PURGE_PENDING` state (`503 ATTACHMENT_PURGE_RETRY`).

Trash list responses include `timezone` (the signed-in user's selected IANA
timezone, resolved safely with `Asia/Kolkata` fallback). The Trash UI formats
`deletedAt` and `restorableUntil` in that timezone rather than the browser
default. Trash list shows `restoreBlockedReason: "PURGE_PENDING"` and retry is
available for interrupted attachment purges.

## Response security headers

`next.config.ts` applies globally:

- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Content-Security-Policy: frame-ancestors 'none'` (minimal clickjacking CSP
  only; no broad script/style CSP that would break Next.js)
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`

Token pages (`/activate*`, `/recover*`) additionally keep
`Cache-Control: no-store, max-age=0`, `Pragma: no-cache` and
`Referrer-Policy: no-referrer` (listed after global headers so they win).

## Client component

`src/components/files/ClientFilesPanel.tsx` exports reusable
`ClientFilesPanel({ clientId })`: accessible uploader (allowed types/size hint),
file list, authorized download links and confirmed move-to-Trash action with
loading/empty/error/live-status states. It sends no object keys and does not
assume a client-side security boundary. The client detail UI lane can mount it
later.

## Verification

```bash
pnpm exec prisma validate
pnpm exec prisma generate
pnpm exec tsc --noEmit
pnpm exec eslint src/server/storage src/server/services/attachments src/app/api/attachments src/components/files src/server/services/trash src/lib/validation/trash "src/app/(workspace)/trash" next.config.ts tests/unit/attachments*.test.ts tests/integration/attachments.test.ts tests/unit/trash-validation.test.ts tests/integration/trash.test.ts
pnpm exec vitest run --config vitest.config.ts tests/unit/attachments-validation.test.ts tests/unit/attachments-storage.test.ts tests/unit/trash-validation.test.ts
pnpm exec vitest run --config vitest.integration.config.ts tests/integration/attachments.test.ts tests/integration/trash.test.ts
```

Integration tests use the guarded isolated loopback `*_test` MySQL database,
run additive migrations, inject an in-memory R2 stub per test (including
put/finalize/delete failure and retry cases), create synthetic records only and
clean up created data. No deployed resources or real storage credentials are
used.
