# Phase 1 — Reproducible local Workers compatibility smoke

Date: 2026-12-27
Status: Local workerd smoke implemented and verified on this host. Deployed Cloudflare staging smoke with isolated remote MySQL/TLS is still pending (owner authorized Phase 1 local work; staging infrastructure/credentials are not available here). No deployment was performed.

Related: `docs/phases/phase-0-compatibility-evidence.md`, `scripts/smoke/local-workerd.ts`, `docs/runbooks/staging-smoke.md`.

## What the command does

`pnpm exec tsx scripts/smoke/local-workerd.ts` is a self-contained local smoke against the guarded test database:

1. Loads `.env.test.local` / `.env.test` and requires `TEST_DATABASE_URL` to pass `scripts/test-db/guard.ts` (loopback host, database name matching `^[A-Za-z0-9_]+_test$`, no production-like names/options).
2. Builds the OpenNext Worker (`opennextjs-cloudflare build`; use `--skip-build` only when `.open-next` is already current).
3. Applies Prisma migrations through the controlled Node runner (`prisma migrate deploy` with `DIRECT_DATABASE_URL` set to the guarded `_test` URL; never from request code).
4. Starts its own local `wrangler dev` server on freshly allocated loopback ports with:
   - an isolated temporary persistence directory (`--persist-to`), so no existing server or local state is reused and stale Hyperdrive state cannot leak in;
   - `--local` only (no `--remote`, no Cloudflare account or credentials);
   - `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` bound to the guarded loopback `_test` URL;
   - a per-run generated synthetic `AUTH_SECRET` and `APP_BASE_URL` passed as Worker vars (never printed);
   - cleanup that terminates only the process group it spawned (never stops an existing Wrangler server).
5. Creates one synthetic `ACTIVE` ADMIN account with a per-run synthetic email and password in the guarded DB (never prints credentials, tokens or DB URLs).
6. Exercises actual HTTP against the local Worker:
   - `GET /api/health` returns 200 with `{ status: "ok", service: "studiocanelle-crm" }`.
   - `POST /api/auth/sign-in` returns 200 and sets `__Secure-authjs.session-token` with `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/` and the 8-hour `Max-Age` on the production build.
   - Session verification: `GET /api/clients` is 200 with the cookie and 401 without it.
   - Create/read/update a synthetic client with an explicit synthetic owner; checks owner, generated `CL-####` code, version `0 -> 1` and persisted fields.
   - Invalid update (`LOST` without a lost reason) is rejected (400 `LOST_REASON_REQUIRED`) with no partial change.
   - Stale update (old `expectedVersion`) is rejected (409 `STALE_VERSION`) with no partial change.
   - Six concurrent authenticated creates return six distinct, valid client codes and the explicit synthetic owner.
   - Authenticated Durable Object WebSocket transport: unauthenticated/cross-origin/non-upgrade rejection, two authenticated sockets receiving only the generic `{"type":"invalidate","scope":"calls"}` event after post-commit note/comment/read/Trash mutations, revocation/session-expiry/inactive-membership socket closure (4401), and missed-update recovery from the authoritative API after reconnect. The Worker verifies the JWT and stored session once, forwards only a minimized durable credential (session id, user id, bounded expiry and hashed opaque token; never the raw JWT or session token), and every broadcast re-queries the session by id and fails closed.
   - Private R2 attachment lifecycle in local workerd emulation: multipart upload with a mixed-case boundary, byte-exact authorized download with private no-store/attachment headers, anonymous 401 and hidden-parent 404 denial, Trash soft-delete/restore with byte-identical download, explicit password-confirmed permanent deletion/purge, and confirmation that the attachment row and object access are gone.
   - Sign-out clears the cookie, revokes the stored session row, and replaying the old cookie returns 401.
7. Cleans up only its exact synthetic fixtures in the guarded DB: synthetic clients, related stage history/services/contacts/activity, synthetic users and sessions, attachment metadata, verification tokens and the exact hashed rate-limit keys (including attachment upload and permanent-delete keys). It verifies zero remaining synthetic rows. Object keys are never logged or asserted; the temporary local persistence directory is removed after stopping its own server. The shared `Service` catalog reference rows and the monotonic `ClientCodeSequence` are intentionally not reset (the app never resets the sequence and it is shared workspace state), and no other database rows are dropped or truncated.

## Local dependency setup (clean checkout)

Prerequisites: Node >= 22.12 (verified on 24.20.0), pnpm 12.23.0, local MySQL 8.4-compatible server reachable on loopback, `mysql` client.

1. Install locked dependencies (postinstall runs `prisma generate`):
   ```bash
   pnpm install --frozen-lockfile
   ```
2. Create the isolated test database (non-destructive):
   ```bash
   pnpm test:db:setup
   ```
3. Configure `.env.test` (untracked) with a guarded URL. Wrangler's local Hyperdrive parser requires a **non-empty password** in the connection string, so use a local password-protected MySQL account limited to the `studiocanelle_test` database. Example local-only setup (choose your own local password; do not commit it):
   ```sql
   -- Run with your local MySQL admin client.
   CREATE USER 'studiocanelle_smoke'@'127.0.0.1' IDENTIFIED BY '<local-only-password>';
   GRANT ALL PRIVILEGES ON studiocanelle_test.* TO 'studiocanelle_smoke'@'127.0.0.1';
   ```
   Then in `.env.test`:
   ```
   TEST_DATABASE_URL=mysql://studiocanelle_smoke:<url-encoded-local-only-password>@127.0.0.1:3306/studiocanelle_test
   ```
   The guard still rejects non-loopback hosts, non-`_test` names and query options. No Cloudflare credentials or external network access are used by this command.
4. Run:
   ```bash
   pnpm exec tsx scripts/smoke/local-workerd.ts
   ```
   If your existing `TEST_DATABASE_URL` has no password, the script fails before building with a message pointing here (Wrangler rejects empty-password local Hyperdrive URLs).

## Verification run on this host

Verified on 2026-12-27 with the full build path and again with `--skip-build`, against a temporary local MySQL user limited to `studiocanelle_test` (removed after verification) and the local test database. Output summary (no credentials/tokens/URLs/object keys logged):

- Guarded migrations applied via controlled Node runner.
- Local workerd health endpoint HTTP 200 (`status ok`).
- Synthetic sign-in cookie flags: Secure, HttpOnly, SameSite=Lax, Path=/, 8h TTL.
- Session verification: authenticated 200, missing cookie 401.
- Client create/read/update with explicit synthetic owner: `CL-0223` (first run) / `CL-0230` (full build run), version 0 -> 1.
- Invalid update rejected without persisting partial changes.
- Stale update rejected 409 `STALE_VERSION`, data unchanged.
- Concurrent client codes: 6 parallel creates, 6 unique codes.
- Realtime transport: upgrade authorization denial, two-socket generic invalidations, revocation/expiry/membership closure, reconnect recovery and Trash invalidation passed under local workerd after credential minimization.
- R2 attachment path: mixed-case-boundary multipart upload, byte-exact download, anonymous/parent-hidden denial, Trash restore and explicit purge passed under local workerd.
- Sign-out revoked session; replayed cookie returned 401; stored session revoked.
- Cleanup removed exact synthetic fixtures (7 clients, 2 users, call logs/comments, attachment metadata, sessions, rate keys) and verified zero leftovers.

The temporary MySQL user was dropped after the run; no server process or smoke temp directory was left behind. A `ps` check showed no lingering workerd/wrangler process and the test DB had zero synthetic smoke users/clients. `pnpm typecheck`, scoped ESLint on the realtime/auth/smoke changes, `tests/unit/calls-realtime.test.ts` and the local workerd smoke passed.

## Compatibility constraints carried from Phase 0

The app already implements the Phase 0 findings: Cloudflare Prisma generator runtime, `@prisma/adapter-mariadb` with `useTextProtocol: true`, `mysql://` -> `mariadb://` normalization, explicit Auth.js expiry/revocation checks against stored sessions, and transaction/version guards. This smoke exercises those paths under local workerd; it does not replace deployed staging evidence.

## Still pending / not covered

- Deployed Cloudflare staging smoke with isolated remote MySQL over TLS and a real staging Hyperdrive configuration, and separate migration/runtime credentials. See `docs/runbooks/staging-smoke.md`. No deployment or remote connection was performed.
- Real staging R2 private attachment retrieval/purge and deployed Durable Object WebSocket flows remain pending authorized staging buckets/bindings and deployment. Local workerd emulation now exercises the local R2 attachment lifecycle and DO WebSocket path but is not staging evidence.
- Provider cost/quota confirmation, staging billing/domain/mail setup and production release approval remain owner/orchestrator gates.
- Node 22 LTS vs the Node 24 host used here: CI pins Node 22; local verification ran on Node 24.20.0.

## Assumptions

- Local workerd + local MySQL remains the approved Phase 1 substitute pending deployed staging smoke.
- The smoke uses the same guarded test database as integration/E2E tests; it never resets it and only removes its own rows as described.
- Production release and real-user use remain blocked on the deployed staging smoke and owner approval.
