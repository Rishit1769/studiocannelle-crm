# Foundation setup runbook (Phase 1)

Scope: reproducible runtime/database/test foundation only. No authentication,
CRM workflows, deployment or paid services are included in this slice.

## Stack pins

- Node >= 22.12 (host validated on 24.20.0), pnpm 12.23.0 (lockfile committed)
- Next.js 16.5.3 (App Router), React 19.3.1, TypeScript 5.9.3
- Tailwind CSS 4.3.5 + shadcn/ui config (`components.json`, `src/lib/utils.ts`)
- ESLint 9.39.5 with `eslint-config-next` 16.5.3; Vitest 5.1.2; Playwright 1.66.1
- Prisma ORM 7.10.1 + `@prisma/adapter-mariadb` 7.10.1 (driver `mariadb`)
- OpenNext Cloudflare 1.21.2 + wrangler 4.177.0; MySQL 8.4 target (InnoDB, utf8mb4)

These match the local compatibility spike in
`docs/phases/phase-0-compatibility-evidence.md`. Deployed staging smoke remains
outstanding and is not claimed by this runbook.

## Local setup

1. `pnpm install --frozen-lockfile` (postinstall runs `prisma generate`).
2. Copy `.env.example` to `.env` and fill local-only values. Keys:
   - `DATABASE_URL` — runtime connection (overridden by `HYPERDRIVE` binding in Workers)
   - `DIRECT_DATABASE_URL` — direct connection used only by Prisma Migrate
   - `TEST_DATABASE_URL` — isolated test database; name must end in `_test`
   - `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` — local wrangler override
   - `AUTH_SECRET` — placeholder for later auth work
3. Create the isolated test database (non-destructive, `CREATE DATABASE IF NOT EXISTS`):
   `pnpm test:db:setup` then put the printed URL into `.env.test` (gitignored).
4. Apply migrations from a controlled runner only (never from request code):
   `DIRECT_DATABASE_URL=... pnpm prisma migrate deploy`

## Runtime database connection

`src/server/db` implements the approved compatibility rules:

- Prisma generator uses `runtime = "cloudflare"`.
- The Prisma client adapter is `new PrismaMariaDb(url, { useTextProtocol: true })`
  because Cloudflare Hyperdrive does not support MySQL prepared statements.
- Hyperdrive `mysql://` URLs are normalized to `mariadb://` before adapter
  construction (`normalizeMariaDbUrl`).
- Runtime resolves the connection from the `HYPERDRIVE` binding first, then
  `DATABASE_URL` outside Cloudflare. Worker-context Prisma clients are
  created per call (request-scoped, never cached at module scope); local Node
  usage may reuse a cached client for the same URL. Migrations use
  `DIRECT_DATABASE_URL` only via `prisma.config.ts` on a separate runner (no
  runtime `DATABASE_URL` fallback).

`wrangler.jsonc` contains only a placeholder Hyperdrive id. No connection
string or password is embedded: set
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in your untracked
environment for local preview and replace the id for staging/production before
deploying.

## Schema and migration scope

Ordered migrations in `prisma/migrations`:

1. `20261227000001_identity_and_settings` — User, Session, Account,
   VerificationToken, WorkspaceSetting.
2. `20261227000002_core_crm` — ClientCodeSequence, Client, Contact, Service,
   ClientService, CallLog, CallDraft, NoteRead, Comment, Mention, StageHistory,
   SavedView, ActivityLog, ImportBatch, Attachment.

Review notes:

- IDs are `cuid`; money is `DECIMAL(19,4)`; timestamps are `DATETIME(3)` UTC.
- Client codes are unique and allocated from the locked `ClientCodeSequence`
  row by service code (never reset on deletion). Deadlock retry belongs with
  that service implementation (spike observed error 1213 under parallel allocation).
- Primary contact invariant is represented by nullable unique
  `Client.primaryContactId`; same-client/exactly-one checks are service-layer.
- FKs are `RESTRICT` for business history, `SET NULL` for optional actor
  references, and `CASCADE` only for pure junctions (`NoteRead`, `Mention`).
- Deferred per approved migration plan (not created yet): tasks/columns/
  checklists, events/attendees, notifications/preferences, scheduled jobs/outbox,
  proposals/service templates, projects/milestones, and polymorphic target/
  parent links for tasks/proposals/projects. Phase 1 `Comment` targets call logs
  only and `Attachment` is client-scoped; later migrations will extend them.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm prisma validate
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration   # requires TEST_DATABASE_URL (loopback, *_test)
pnpm build
pnpm test:e2e           # builds and starts Next on 127.0.0.1:3000
```

Cloudflare local preview commands (configuration present, deployment not run):

```bash
pnpm cf:build
pnpm cf:preview
```

## Safety guards

- Integration tests require `TEST_DATABASE_URL`, a loopback host and a database
  name matching `^[A-Za-z0-9_]+_test$`; anything else (including any `prod` name,
  encoded punctuation/slashes or query parameters such as `socketPath`) is
  refused before migrations or queries run. `scripts/test-db/setup.sh` applies
  the same name rule and loopback-only admin host check.
- CI runs against an ephemeral MySQL 8.4 service database only.
- No destructive commands, real credentials, deployments or external services
  are part of these workflows.

## Database logins

The running app needs only `SELECT, INSERT, UPDATE, DELETE`; create that login
with `scripts/db/runtime-grants.sql` and use a separate account for migrations.
Remote MySQL must use TLS.
