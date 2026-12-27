# Phase 0 — Architecture proposal for approval

## Repository and scope

Baseline main 3f1094a contains README only. The approved dream_build.md hash is 2886963bc83a304aa20d58817c3e994ea129dd1b2929b07555af45083e1cec51. Existing untracked progress and FORCE runner were inspected. Preserve the specification and existing review tooling. No application, migrations, dependencies or infrastructure exist.

Adopt the tree in §8: Next App Router with (auth), (workspace) and api; feature directories for the specified domains; server/auth, db, services, permissions, jobs, realtime and storage; shared validation/dates/csv/types; prisma, scripts/backup, tests/{unit,integration,e2e,fixtures}, docs/{architecture,decisions,phases,runbooks}, workflows and configuration. Add only implemented routes.

## Runtime and compatibility decisions

Propose Node 22 LTS for controlled build/migration runners, Next 16 with React 19, TypeScript 5, Tailwind 4, shadcn/ui, TanStack Table 8, dnd-kit, Zod 4, pnpm 10, Vitest and Playwright; pin exact compatible patch versions and lockfile after an isolated spike. OpenNext supports Next 16 and Node runtime on Workers with nodejs_compat; verify adapter peer range. MySQL 8.4 InnoDB, Prisma ORM 7 with MySQL-compatible adapter candidate @prisma/adapter-mariadb. Use Prisma Migrate via direct TLS connection to isolated database from controlled Node runner, never from request runtime. Candidate binding Hyperdrive for runtime, with query caching disabled for mutable data. Cloudflare documents MySQL support but explicitly excludes protocol prepared statements. This is a material compatibility risk for Prisma adapter, requiring actual transaction and parameterized query verification. Do not substitute PostgreSQL or bypass security. If Hyperdrive fails, evaluate direct Worker TCP over approved private connectivity with compatible adapter and TLS; owner approval required for changed topology.

Sources reviewed: https://opennext.js.org/cloudflare ; https://opennext.js.org/cloudflare/howtos/workerd ; https://developers.cloudflare.com/hyperdrive/reference/supported-databases-and-features/ ; https://www.prisma.io/docs/orm/v7/core-concepts/supported-databases/database-drivers ; https://authjs.dev/getting-started/adapters/prisma ; https://dev.mysql.com/doc/refman/8.4/en/innodb-backup.html ; https://fullcalendar.io/pricing .

FullCalendar standard (MIT commercial use) with community month/week/day/list and custom accessible horizontal milestone view. Premium timeline starts at USD 480 and is excluded from proposed spend. Auth.js with server-side active membership checks and revocable session store is candidate, not yet validated on Workers. No public registration. Use approved email ownership proof and expiring one-use hashed activation/recovery tokens, strong password hashing if credentials chosen; prefer approved identity provider if runtime hashing/session compatibility fails. Secure HttpOnly SameSite cookies, CSRF/origin checks, authentication rate-limits, revocation and expiry on every protected path. Exactly the four specified normalized email identities are provisioned pending idempotently; do not activate, reset, send or create mailboxes in seed. Last-active-admin guard transaction locks registry rows. Every active user sees all workspace business records; private drafts and personal read markers remain scoped per author/reader.

## Topology

Browser → Workers/OpenNext → Zod service layer → Prisma → private MySQL. Candidate managed MySQL 8.4 (e.g. Cloud SQL/RDS) or studio-operated server reachable via approved private network. Require TLS certificate validation and least-privilege runtime account; separate migration and backup accounts. Independent dev/staging/production databases, buckets and credentials. R2 private attachments: authorized metadata lookup, content-type and size validation, short-lived access only. Durable Objects authenticated WebSocket broadcasts after commit, revalidate from MySQL on reconnect, validate active membership at connection and revocation. Cron scans durable database job rows, locks/claims due jobs transactionally, checks current entity state, deduplicates by key and retries with backoff. Use in-app notifications; mail disabled until owner approves provider and domain verification. UTC persisted, user IANA zone default Asia/Kolkata. No public caches of authenticated records.

## Proposed relational schema (logical Prisma blueprint)

Common editable model fields: String @id (cuid), createdAt/updatedAt DateTime(3), createdBy/updatedBy where applicable, deletedAt/deletedBy optional, version Int default 0. Monetary fields Decimal(19,4), currency Char(3). Normalize emails and phones; utf8mb4; no arrays. FK references Restrict for business history, Cascade for pure junctions only on confirmed permanent removal. Optional link fields explicitly nullable. Primary contact uses nullable Client.primaryContactId with service guard verifying same client, exactly one primary where contacts exist. Stage enum includes New, Contacted, Interested, Discovery Scheduled, Proposal Sent, Negotiation, Won, Lost, Nurture. Priority enum Hot/Warm/Cold; statuses as approved.

| Prisma model | Fields, keys and indexes |
|---|---|
| User | unique normalized email, name, ADMIN, state pending/active/inactive, timezone, invitedAt; index state |
| Session, Account, VerificationToken | User FK, unique hashed token/session identifier, expiry, revokedAt; provider account unique; index user and expiry |
| Client | unique monotonic code, brand, normalized brand, website/social, industry/city/source, stage/priority, owner FK, Decimal estimated value, currency, close month, next action/date, last contacted, lost reason/details, DNC; indexes stage/owner/priority, normalized brand, nextActionAt |
| ClientCodeSequence | singleton counter; allocate via locked row/increment transaction; never reset on deletion |
| Contact | client FK, name/title, normalized phone/email, primary marker derived from Client; indexes client, phone and email |
| Service, ClientService | unique service key, composite client/service PK, Other detail |
| CallLog | client/contact/author FK, calledAt, outcome, business info, discussion, needs, budget/timeline, objections, next action/date, teamInput; index client/calledAt and author/calledAt |
| CallDraft, NoteRead | unique author/client draft, payload JSON, updatedAt; unique note/user read, readAt; index user/readAt |
| Comment, Mention | author, body, exactly one note or task target; mention composite comment/user key |
| StageHistory | client FK, prior/new stage, actor, timestamp, reason; client/time index; append-only |
| TaskColumn, Task | stable column id/scope/name/position/terminal; task title/description, nullable client/project FK, column, Decimal position, assignee, dueAt, priority; indexes column/position, assignee/dueAt |
| ChecklistItem | exactly one task/project FK, label, checked, position, completion actor/date |
| Event, EventAttendee | optional client FK, type/title/start/end/location/link/notes, start/end indexes; composite event/user key |
| Proposal, ProposalService, ServiceTemplate | client/version unique, scope, services via junction, Decimal amount, currency, status, sentAt, validUntil, file FK; template service/title/scope/price min/max |
| Project, ProjectService, Milestone | unique client FK for one onboarding, owner, name, service junction, status, deadline; milestones project/title/date/state |
| Attachment | unique private object key, display name, MIME, bytes, uploader, exactly one client/task/proposal/project parent |
| SavedView | user FK, name, JSON filters/columns/order, unique user/name |
| Notification, NotificationPreference | recipient/type/entity/time/readAt, index recipient/readAt; one preference row per user, channels/digest timezone/time |
| ScheduledJob | type/reference/dueAt/state/attempts/unique idempotency key/redacted last error; index state/dueAt |
| WorkspaceSetting | stable key, validated value (branding/stale days/templates/retention) |
| ActivityLog | actor ID, entity type/id, action, redacted metadata, timestamp; append-only index entity/time |
| ImportBatch | actor, source metadata, counts, state, row errors, completedAt |

Use service transactions for contact/client integrity, open-stage invariants, late-call next-action confirmation and newest actual call date, version compare-and-swap, lost reason/future nurture date, stage history + outbox, task moves, import batch commit and idempotent Won project/checklist creation. Trash recursively hides dependent records from normal reads; preserve child deletion provenance so restore only recovers children deleted by same action. Permanent deletion confirms consequence and fresh authorization; delete storage objects via replay-safe job, retain minimal redacted audit metadata; 30-day Trash retention. Raw SQL reviewed and parameterized. Query plans measured against 5,000 synthetic leads.

Migration order: (1) identity/session and workspace settings; (2) core sequence/client/contact/service junctions, calls/drafts/reads/comments, stage history, saved views, audit/import and core attachments; (3) tasks/events/attendees/notifications/outbox and link extensions; (4) proposals/templates; (5) projects/milestones/checklists and remaining FKs. Review generated SQL before applying; validate empty and upgrade paths on isolated MySQL. No destructive migration without approval. Daily encrypted consistent snapshot/dump using separate backup credential, restricted offsite retention; propose 30 days, RPO 24h/RTO 4h subject to owner acceptance. Restore to isolated instance and verify counts, FK integrity, login and sample transactions.

## Cost and smoke plan

Cloudflare Hyperdrive Free allows 100,000 statements/day; paid plan removes that limit (https://developers.cloudflare.com/hyperdrive/platform/pricing/). Workers, R2, Durable Object and Cron plan quotas/usage quote still required; budget provisional USD 5–15/month Cloudflare plus MySQL hosting estimate USD 15–60/month and mail USD 0–20/month if approved. Estimates are planning allowances, not provider quotes; confirm region, storage, backup, egress, traffic, isolation, account billing and tax before spending. FullCalendar standard $0. No services provisioned.

Before Phase 1, using authorized nonproduction account and isolated MySQL, scaffold throwaway compatibility spike with pinned dependencies, create minimal migration and apply via controlled runner, build OpenNext and preview under workerd; deploy staging-only with explicit authorization and private DB config. Perform parameterized create/read/update, committed transaction and forced rollback, concurrent allocation, secure session verification/revocation/unknown identity denial, TLS and connection pooling checks; record exact restrictions and versions. Exercise R2 private retrieval, DO authenticated reconnect, Cron durable dedupe and backup restore. Required live evidence is outstanding because no authorized chosen provider/database or deployment configuration has been supplied. Do not infer compatibility from component docs.

## Phase 1 sequence and acceptance

1. Runtime foundation, schema/migrations and isolated CI setup after compatibility approval.
2. Auth/bootstrap and permission guards, audit/trash shared service.
3. Clients/contacts/CSV/follow-ups with transactional invariants, DNC, search and views.
4. Calls/drafts/read tracking/comments/mentions and live updates; linked follow-up idempotency and populated meeting form.
5. Responsive shell, core home, detail and quick add, keyboard/mobile testing.
6. Integration and staging: four exact equal accounts, deny unknown/inactive/expired for every protected operation, duplicate warning/override, concurrent code uniqueness, DNC, CSV mapping/preview/formula escaping, latest-call and stale conflict, per-user unread live two sessions, soft-delete/restore/audit, timed lead <60s and call <120s phone. Validate migrations, backup/restore and deployment smoke. CI lint/typecheck/unit/schema and migration validation/isolated MySQL integration/Playwright E2E/production build. Scope only completed features.

Phase 2 follows owner closure approval: tasks/calendar/pipeline/home/realtime and inbox/reminders. Phase 3 reports/proposals/templates/automation and approved calendar integration. Phase 4 projects/onboarding/milestones and separately approved integrations plus security/performance/backup/release verification. Every gate requires explicit owner approval and FORCE unblock.

## Decisions requested

Approve or amend schema and migration order, hosting provider and private network/TLS design, staging smoke authorization and spending cap, exact authentication provider/activation/recovery and verified mail delivery, R2/DO/Cron and reminder channels, backup retention/recovery objectives, neutral branding and production domain, reporting connected outcomes and allocation policy, and Phase 1 scope. Approve each third-party integration separately later. No deployment, implementation or paid resources authorized by this proposal.

Evidence: approved spec checksum verified, repository inspected, official documentation reviewed. No executable application tests, deployed smoke, migration, backup or provider compatibility verification performed yet. Phase 0 approval and live compatibility evidence remain pending.
