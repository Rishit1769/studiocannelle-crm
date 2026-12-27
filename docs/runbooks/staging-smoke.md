# Staging smoke runbook (deferred; not yet executed)

Status: Not executed. No Cloudflare credentials, staging Hyperdrive configuration or isolated remote MySQL/TLS connection is available on this host. This runbook defines the required authorized staging workflow only. Nothing here authorizes deployment, Cloudflare resource creation or production connection; do not claim a deployed smoke passed until an authorized operator runs and records it.

Scope references: approved specification §4.2–4.3, §9, Phase 1 acceptance and §11. Local substitute evidence: `docs/phases/phase-1-local-compatibility.md` and `scripts/smoke/local-workerd.ts` (local workerd only; not staging proof).

## Required authorized access (not present in this repository)

Before running, an authorized owner/operator must supply, out of band and never in Git or logs:

- Cloudflare account access for the chosen **staging** account: an authorized `wrangler login` session or scoped API token for staging only (Workers script deploy/version access for staging; Hyperdrive configuration read/update as needed; no production account or production resources).
- A **staging-only** Hyperdrive configuration id and its origin connection to an isolated staging MySQL database over TLS. Replace the placeholder `00000000000000000000000000000000` in staging deployment configuration only; do not commit staging/production ids or credentials. Do not point staging at production, development or test databases.
- An isolated staging MySQL 8.4 database with TLS certificate validation enabled, and **separate least-privilege accounts**:
  - runtime account (used through Hyperdrive) with only DML privileges needed by the app;
  - migration account (used only by the controlled Node migration runner) with DDL privileges;
  - optionally a separate backup account for backup/restore verification (out of scope here).
- Staging-only environment values kept in the operator's secret store or Cloudflare secrets: `AUTH_SECRET` (unique per environment, >= 32 chars), `DIRECT_DATABASE_URL` for the migration runner, and staging Worker secrets/vars as needed. No values are documented or stored here.
- Explicit owner authorization for the staging deploy scope, spend cap and test identity/account use. No real-user production data or production logs may be used; synthetic staging identities are preferred. If approved staging admin identities are used, never log passwords, session cookies, tokens or DB URLs.

Environment isolation requirements (spec §4.3): separate development, staging and production databases, storage buckets (R2 bucket `studiocanelle-attachments-staging`, distinct from local/dev and production; see `docs/runbooks/storage.md`) and credentials. Never reuse `AUTH_SECRET`, database accounts, Hyperdrive configs or buckets across environments. Never run this runbook against production.

## Preflight (local, no deployment)

1. Confirm the repository commit and that `dream_build.md` and approved spec are unchanged; record commit SHA, date/time, Node/pnpm versions and pins from `package.json`.
2. Validate schema and quality gates: `pnpm install --frozen-lockfile`, `pnpm prisma validate`, `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:integration`, `pnpm build`.
3. Run the local substitute smoke: `pnpm exec tsx scripts/smoke/local-workerd.ts` (guarded loopback `_test` DB via local Hyperdrive). Record its results; this does not replace staging.
4. Verify guard behavior: the local/test guard refuses non-loopback and non-`_test` URLs. Staging migration/runtime URLs are intentionally not accepted by that guard and must be supplied only to the authorized staging runner, never to integration/E2E tests.

## Staging migration (controlled runner, TLS, migration credential)

1. From an authorized operator environment with the staging migration credential, point `DIRECT_DATABASE_URL` at the isolated staging MySQL database with TLS required/certificate validation configured per provider documentation. Never expose this URL to the Worker runtime or browser.
2. Review pending migrations (including ordered additions `20261227000001_identity_and_settings`, `20261227000002_core_crm`, `20261227000003_auth_credentials`, `20261227000004_attachment_storage_lifecycle` and any later reviewed migration). Apply with the controlled runner only:
   ```bash
   DIRECT_DATABASE_URL='<staging-migration-url-from-secret-store>' pnpm exec prisma migrate deploy
   ```
   Use the approved non-production TLS settings; do not disable certificate verification. Record migration names/applied timestamp and exit status; do not record the URL or password. Confirm `prisma migrate status` shows no pending/failed migrations.
3. Confirm the runtime account cannot run DDL (least privilege) and that TLS is enforced by the server/provider (verify connection status/cipher/certificate evidence via provider or MySQL session status, without printing credentials).

## Staging Worker deployment (explicit authorization required)

1. Only after explicit staging authorization: create/verify the isolated staging Hyperdrive configuration and staging private R2 bucket (if its lane is approved) in the staging account. No resource creation is performed by this repository or by the local smoke.
2. Configure staging Worker secrets/vars out of band (`AUTH_SECRET`, `APP_BASE_URL` = staging https origin, `HYPERDRIVE` binding to the staging Hyperdrive config, staging R2 bucket binding). Keep deployment configuration for staging separate from production; never commit secrets.
3. Build and deploy the reviewed commit to the staging Worker/version only, with an operator-authorized Cloudflare account. Record Worker version/deployment id and commit. **Do not deploy production.** Do not use `wrangler --remote` from test scripts.

## Staging smoke steps and evidence

Run over HTTPS against the staging deployment using synthetic staging fixtures (or owner-approved staging identities). Capture only redacted results:

1. **Health**: `GET /api/health` returns 200 `{ "status": "ok", "service": "studiocanelle-crm" }` over HTTPS.
2. **TLS/connection**: verify staging Worker reaches only the isolated staging MySQL via Hyperdrive with TLS validation; record provider/session TLS evidence, not connection strings. Confirm no test/local DB fallback exists in the runtime (runtime resolves `HYPERDRIVE` binding; `DATABASE_URL` fallback only if no binding is present in the Worker context).
3. **Synthetic sign-in/session**: sign in as a synthetic active staging admin; confirm `__Secure-authjs.session-token` with `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, 8h TTL; verify authenticated request succeeds and unauthenticated request is rejected; sign out and verify the session row is revoked and the old cookie is rejected.
4. **Database read/write/transactions**: create/read/update a synthetic client with an explicit synthetic owner; verify invalid update leaves data unchanged; verify stale-version update returns 409 with no partial write; verify concurrent creates yield unique client codes. Confirm cleanup of exact synthetic staging fixtures (including rate-limit keys) under an approved cleanup procedure; never truncate or drop the staging schema.
5. **Migrations**: confirm controlled migration runner succeeded with the migration credential and runtime account could not perform DDL.
6. **Logs/secrets**: confirm no passwords, session cookies, tokens, auth secrets or DB URLs appear in staging Worker logs or responses; record only redacted evidence.
7. **Backup/restore (separate approved step)**: if in scope for staging, verify an isolated backup restore separately; do not restore over the live staging DB without authorization.

Record in review evidence: commit SHA, staging Worker version/deployment id, migration versions, test timestamp/operator, results per step, redacted TLS/Hyperdrive evidence, cleanup confirmation, and any unresolved failures. Never record secret values, cookies, tokens or full connection strings.

## Rollback and failure handling

- If staging smoke fails or exposes a compatibility issue, stop; do not proceed toward production. Fix in an authorized change, rerun local checks and repeat staging smoke.
- Roll back the staging Worker to the previously reviewed version using the authorized deployment workflow; migrations are additive and must be assessed before any rollback. No destructive migration without owner approval.
- Production release remains pending owner approval even after staging smoke passes; deployed staging smoke is still required evidence before production release.

## Scope gaps / pending lanes

- Local workerd smoke now covers R2-emulated private attachment upload/download/restore/purge and authenticated Durable Object WebSocket flows, including minimized credential handling. Real staging R2 private attachment retrieval/purge and deployed Durable Object WebSocket flows still require authorized staging buckets/bindings and deployment; local R2 emulation is not staging evidence.
- Provider cost/quota/terms confirmation, staging account/billing/domain/mail setup and backup/restore drill remain separate owner-approved steps.
