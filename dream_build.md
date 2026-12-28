# Studio CRM — Dream Build
**Version:** 1.3
**Status:** APPROVED (by Rishit Singh)
**Date:** 28 December 2026

> Revision 1.3 (approved): production deployment, staging infrastructure and inter-phase approval gates removed; phases proceed continuously on recorded acceptance evidence.

## 1. Developer operating instructions

This document is the product, architecture and phased delivery specification for a private CRM for a four-person creative studio. It supersedes the earlier three-user, Supabase/PostgreSQL/Vercel design. Read it completely before making any changes.

- Start with Phase 0 only: inspect the existing repository (if any), propose a folder structure, Prisma schema and migration plan, account bootstrap and acceptance tests. Record the decisions and defaults in the architecture decision log and proceed directly to Phase 1.
- Proceed phase by phase without waiting for separate approval or deployment checkpoints between phases.
- Do not substitute the confirmed stack, add paid services, change the fundamental data model, or activate external integrations without explicit justification.
- Build production-quality functionality, not a static UI mockup. Do not claim functionality is complete unless implemented and tested.
- Use fake demo clients, contacts and call data. The four real account identifiers are the only initial identities; never put real client data or credentials in seed fixtures.
- Work in Git with focused commits. Never push secrets, client data or database dumps. Maintain an architecture decision log, phase reports and test evidence.
- Avoid destructive database operations, real email sends or billable resources unless required.

## 2. Product vision

The studio offers brand identity, digital experiences and creative direction. Its CRM must be the shared source of truth for prospecting, outreach, calls, meetings, follow-ups, sales, proposals, delivery and business performance.

### Objectives

1. Add a lead in under one minute on desktop or phone.
2. Log a meaningful call in under two minutes.
3. Understand any client's current status in under 30 seconds.
4. Keep every open lead assigned to an owner with a next action and due date.
5. Make all studio activity visible to the whole team without relying on individual spreadsheets or personal chats.
6. Provide one connected workflow from initial enquiry to won deal, project delivery and reporting.

## 3. Team, accounts and permissions

### 3.1 Initial account registry (confirmed)

| Display name | Login email | Role | Access |
|---|---|---|---|
| Rishit Singh | rishit.singh@studio.xyz | Admin | Full workspace access |
| Harsheel Chawda | harsheel.chawda@studio.xyz | Admin | Full workspace access |
| Raunak Singh | raunak.singh@studio.xyz | Admin | Full workspace access |
| Navleen Malhotra | navleen.malhotra@studio.xyz | Admin | Full workspace access |

All four accounts have the **same role, privileges and data visibility**. There is no founder/outreach hierarchy, private lead visibility or owner-only restriction. Assignment and ownership determine responsibility, not access. Default lead owner: Navleen Malhotra, editable by any member.

### 3.2 Authentication and account provisioning

- Private, allowlisted CRM. No public registration or anonymous access.
- Bootstrap exactly these four user identities through an idempotent provisioning command. Normalize email addresses to lowercase; enforce unique identity. No automatic access for other email addresses or simply for belonging to the domain.
- Provision accounts as pending until verified/activated through a secure invitation flow. Prefer a single-use, expiring invitation link and password setup with secure hashing or a supported identity provider. Invitation links may be delivered out-of-band by an administrator; no mailbox service or domain mail delivery is required.
- Never preset shared passwords, invent working email credentials, commit secrets or send invite emails during seed/test runs.
- Provide secure sign-in, sign-out, account recovery, session expiry and session revocation. Rate-limit authentication and recovery endpoints.
- Authentication: Auth.js with a runtime-compatible provider/session implementation.
- Inactive accounts and invalid/expired sessions cannot access the application or files.
- Adding another user, resetting accounts and deactivating members require deliberate administrator confirmation. Prevent accidental removal of the last active admin.

### 3.3 Shared permissions matrix

| Capability | All four admins | Unauthenticated or inactive user |
|---|---|---|
| View all clients, contacts, financial amounts, proposals, tasks, projects, files and reports | Yes | No |
| Create, edit, assign, comment, schedule and move records | Yes | No |
| Soft-delete and restore records | Yes | No |
| Permanently delete eligible records with explicit confirmation | Yes | No |
| Import/export workspace records | Yes | No |
| Manage members, templates, stages, workspace settings | Yes | No |
| View audit history | Yes | No |
| Edit or erase audit records via normal application interfaces | No | No |

All APIs, Server Actions, uploads, downloads, exports and real-time subscriptions must enforce authentication and active admin membership server-side. Do not rely on hiding buttons or client-side checks. Owner and assignee filters are convenience views, not security boundaries. No additional roles are implemented unless explicitly required.

Soft deletion moves records into Trash, restorable for 30 days. Permanent deletion must require a clear consequence warning, confirmation, fresh authorization where appropriate and an audit entry. Define dependency/cascade behavior and retention before applying migrations. Preserve minimal audit metadata without retaining deleted sensitive content indefinitely; restrict raw database and infrastructure access separately from CRM permissions.

## 4. Confirmed and proposed technical architecture

### 4.1 Confirmed stack

| Layer | Technology |
|---|---|
| Application | Next.js (App Router), React, TypeScript |
| Styles / UI | Tailwind CSS, shadcn/ui |
| Hosting | Cloudflare |
| Database | MySQL |
| ORM | Prisma |
| Migrations | Prisma Migrate |
| Table | TanStack Table |
| Drag and drop | dnd-kit |
| Calendar | FullCalendar (community-compatible features) |
| Validation | Zod |

Supabase, PostgreSQL, PostgreSQL RLS and Vercel are not part of the architecture.

### 4.2 Proposed implementation choices

| Layer | Proposal |
|---|---|
| Cloudflare runtime | Workers + OpenNext adapter |
| Database connectivity | Prisma's supported MySQL driver/adapter, with connection configuration usable in the Worker runtime |
| MySQL | MySQL database (local/isolated instance for development and testing) |
| Authentication | Auth.js or a secure, supported equivalent |
| Private files | Cloudflare R2, private bucket with authorization-controlled short-lived access |
| Scheduled work | Cloudflare Cron Triggers; durable job/reminder state in MySQL |
| Real-time | Authenticated WebSockets coordinated through Durable Objects; fallback revalidation if needed |
| Email | Approved transactional mail provider, e.g. Resend, subject to cost/domain verification |
| Package manager | pnpm |
| Tests | Vitest, Playwright, real MySQL integration tests |
| CI | GitHub Actions |
| Quality | ESLint, formatting, type checking, structured logs |

These proposals are not verified compatible merely by being listed. Before building Phase 1, consult current official Cloudflare, OpenNext, Prisma, MySQL, Auth.js and calendar documentation. Demonstrate a local Worker-runtime smoke test against an isolated MySQL database (read/write/transaction), session verification, and migration from a controlled runner. Confirm support for driver, runtime flags, connection pooling, TLS, database network access and migration workflow. Check current quotas and licensing for every service, including calendar licensing. Do not replace MySQL with a different database or run a publicly exposed database as a shortcut. If the combination is blocked, adopt an alternative compatible Cloudflare topology and record the decision in the architecture decision log; do not silently change stack.

### 4.3 Boundaries

Browser → authenticated Next.js application on Cloudflare → validated service layer → Prisma → MySQL.

The application also uses private file storage, a real-time channel and a scheduled reminder worker. Workers must not depend on a writable persistent filesystem, long-running in-process timers or a conventional always-on Node server. Keep migrations in a suitable controlled execution environment. Never ship database credentials to the browser. MySQL remains the authoritative source of records; caches and WebSocket events are not authoritative.

Use isolated development and test databases and storage. Maintain reproducible dependency versions and environment configuration. Use least-privilege runtime database credentials distinct from migration credentials.

## 5. UX and design direction

Build a restrained, premium desktop-first web application that genuinely works on phones. Use the neutral "Studio CRM" identity until branding is supplied. The interface must be original: clean typography, restrained accent colours, strong hierarchy, compact tables, useful whitespace, predictable navigation and accessible contrast. Avoid gratuitous gradients, glass effects, decorative badges, heavy animations or oversized filler headings.

- Persistent sidebar on desktop, collapsible navigation on small screens.
- Main navigation: Home, Clients, Pipeline, Calendar, Tasks, Reports, Settings. Proposals and Projects are exposed when implemented; links must not lead to fake screens.
- Global search, keyboard navigation and **+ Quick add** (lead, call note, task, meeting).
- Loading skeletons, useful empty states, error recovery, explicit success/failure feedback, destructive-action confirmations and undo/restore where practical.
- Responsive forms that can be completed one-handed; preserve drafts on interruption.
- Desktop table should remain useful at high lead counts; mobile should use a compact list/cards with core actions, rather than force horizontal scrolling for essential actions.
- Accessible focus states, semantic forms, keyboard-accessible drag/drop alternatives, reduced-motion support and color-independent status cues.
- Store dates in UTC, display in the selected user time zone (default Asia/Kolkata), INR default currency.

## 6. Feature specification

### 6.1 Home

One actionable overview:
- Today's follow-ups, overdue items, upcoming meetings this week and due tasks.
- Unread call notes for the current user, with a dedicated view.
- Leads per sales stage, pipeline snapshot and recent shared activity.
- Clickable summary items lead directly to the filtered underlying records.
- Personal filters for assigned work, but the default workspace remains shared.

### 6.2 Clients and leads

Clients table:

| Field | Behavior |
|---|---|
| Client ID | Stable sequential human-readable code, e.g. CL-0001; never reused |
| Brand name | Required |
| Primary contact | Contact name, phone and email; supports multiple contacts |
| Requirement | Multi-select Brand Identity, Digital Experiences, Creative Direction, Other + free-text detail; "All of the above" selects first three |
| Stage | Sales stage enum/configured state |
| Follow-up note | Specific next action |
| Follow-up date/time | Overdue marked red, today amber, accompanied by readable status |
| Owner | Default Navleen, any active member selectable |
| Priority | Hot / Warm / Cold |
| Last contacted | Derived from latest eligible call log |

Support inline editing of stage, next action, date and priority, plus server-side pagination, sorting, filters, search, column visibility and saved views. Default views: All, Follow-ups today, Overdue, Hot leads, Needs team input (formerly founder input).

Warn about duplicate normalized brand names, phone numbers and email addresses before saving. A warning may be overridden deliberately, except system-unique identifiers. Provide validated CSV import with mapping, preview, duplicates and row-specific errors; confirm before committing. Support CSV export of selected/filtered data and entire workspace where appropriate. Escape spreadsheet formulas in exports. Log import/export actions.

Client detail: header shows brand, ID, stage, requirements, owner, priority and next action. Tabs: Overview, Call notes, Tasks, Meetings, Files, Activity; add Proposals and Projects when implemented. Overview includes multiple contacts, website/social links, industry, city, lead source, estimated value, currency and expected close month.

Do-not-contact flag is prominent and blocks call initiation and outreach actions in the CRM, including quick actions and relevant automated follow-ups. Do not silently remove it on editing a lead. Record the authorization and reason for any explicit change.

### 6.3 Call logging and collaboration

Call notes must be fast on mobile and desktop.

| Field | Validation |
|---|---|
| Call date/time | Required, prefilled with current local time |
| Contact spoken to | Required, belongs to selected client |
| Outcome | Required: No answer, Call back, Interested, Meeting booked, Not interested, Wrong number |
| Business information | Optional |
| Discussion | Required unless outcome is No answer |
| Customer's stated needs | Optional |
| Budget and timeline | Optional |
| Objections / concerns | Optional |
| Next action and date | Required for open leads; not required if legitimately closed |
| Needs team input | Optional shared attention flag |

Saving the note and related next-action updates is transactional. Update last contacted from the actual newest call, not the creation time of a late-entered note. An older call must not overwrite a newer next-action decision without explicit confirmation. Drafts autosave without publishing to the shared timeline, with recovery and discard.

Show unread markers per user, comments and @mentions. Other team members see new committed notes without refreshing. A note becomes read only for the user who views it; mark-unread is supported if useful. All four can see and comment on all notes. Provide configurable intro-call script and discovery checklist in Settings.

"Call back" can create a linked follow-up without duplicate tasks/events; "Meeting booked" opens a populated meeting form. Never create a meeting with an invented time. Show clear status if creating a linked item fails.

### 6.4 Sales pipeline

Separate pipeline board (not the task Kanban).

New → Contacted → Interested → Discovery Scheduled → Proposal Sent → Negotiation → Won / Lost / Nurture.

- Cards show brand, owner, priority, value, next action and follow-up date.
- Drag/drop and keyboard movement use the same server-side transition validation and concurrency checks.
- Moving to Lost requires a reason: Budget, Timing, Chose another, No response, Not a fit, Other (details).
- Moving to Nurture requires a future check-back date.
- Open leads require next action, owner and due date; closed Won/Lost no longer count as overdue active sales follow-ups.
- Flag no activity for 7 days (configurable); define meaningful activity as logged contact, note or stage change, rather than passive page views.
- Store stage history with actor and timestamp for reports; warn about stale edits and do not silently overwrite another user's changes.
- Later automation: Proposal Sent schedules a follow-up 3 days later if not already scheduled; Won initiates onboarding and notifies team members.

### 6.5 Tasks board

Columns: To Do → In Progress → In Review → Done, with renamable labels and stable internal IDs. Tasks include title, description, optional client/project, assignee, due date, priority, checklist, comments and attachments.

- Drag/drop ordering persists, keyboard movement supported.
- All four users can fully manage all tasks. "My tasks" is a filter.
- Filter by assignee, client, priority and due-this-week.
- Tasks with due dates appear on calendar automatically from the same record. Rescheduling updates the task, not a duplicate meeting.
- Live changes visible across authenticated clients; rollback/reconcile failed optimistic updates.

### 6.6 Calendar and timeline

Month, week, day and agenda views; event types meeting, follow-up, deadline, internal. Link to a client optionally, add attendees, start/end time, location or meeting URL and notes. Drag-to-reschedule with conflict warnings for same attendees and validation of time intervals. Filters for member, client and type.

Timeline: horizontally grouped client deadlines and milestones. Use a custom accessible or appropriately licensed view if the required FullCalendar timeline feature is paid; do not purchase a paid licence.

Reminders: 1 day and 1 hour before applicable events, plus morning digest at a configurable local time (proposed 09:00). Include due tasks, follow-ups, overdue items and unread/new notes according to preferences. Store event timestamps UTC; calculate calendar day boundaries and reminder times in each user's IANA time zone. Handle reschedule, cancellation, overdue, daylight-saving zones, retries and duplicate jobs.

### 6.7 Proposals and commercial tracking

Proposal records: client, version, services, scope, amount, currency, status (draft/sent/accepted/declined/expired), sent date, validity, private attached file. Service templates contain scope and price range. Everyone can view and edit amounts. Track proposal history and prevent accidental version overwrite. Link to accounting tools later for invoices/payment status; no full accounting system in scope.

### 6.8 Projects and onboarding

After the deal is Won, create a linked project once (idempotent onboarding). Project contains client, service(s), owner, status, deadline, milestones, tasks and files. Initial onboarding checklist: contract, advance payment, brief, assets, kickoff. Surface progress and due milestones in the calendar/timeline. Later: time tracking, delivery status and an optional client portal with separate access design; do not grant a prospective external client the internal admin role.

### 6.9 Reports

- Weekly calls made, connect rate and meetings booked; breakdown by team member and time range.
- Stage-to-stage conversion and average days to close; capture historical transitions to avoid inferring history from current state.
- Pipeline value by stage and service; clarify allocation for multi-service clients so totals are not double-counted.
- Won/lost by lead source and lost reason.
- Filters, export, documented definitions, correct zero-denominator handling. Report calculations must reconcile against hand-counted seed fixtures.

Define connect rate as connected outcomes / eligible call attempts; proposed connected outcomes are Call back, Interested, Meeting booked and Not interested, subject to business confirmation. Explicitly distinguish "meeting booked" call outcome from actual meeting records. Weekly periods and reporting dates use the selected timezone; money uses decimal arithmetic, with currencies grouped unless a documented conversion policy exists.

### 6.10 Notifications and automation

Provide in-app inbox, unread badge, mark read and preferences. Notify relevant users on mention, assignment, team-input flag and won deal; do not send sensitive content unnecessarily in email. Daily digest per active user. Use transactional outbox or equivalent durable job state; stable idempotency keys, delivery attempts, backoff, deduplication and observability. Jobs must re-check current record state before delivering stale reminders.

Later integrations: Google Calendar two-way sync, Gmail logging, email templates, WhatsApp click-to-chat, website enquiry form creating leads, storage links and human-approved AI drafts of call-note summaries. Document each provider and its required OAuth scopes; support disconnect/revocation. Never send marketing or outreach automatically without a documented policy and applicable consent/legal checks.

## 7. Data model blueprint (Prisma + MySQL)

The following logical entities must be mapped to a reviewed Prisma schema and migration; this is not a claim that executable migrations already exist. Choose supported MySQL-compatible IDs, FK relations, indexes, enums and defaults in Phase 0. Use a transaction-safe monotonic client-code allocation that cannot reuse codes after deletion. Prefer normalized relationships to PostgreSQL-style arrays; use JSON only for suitable non-query-critical metadata. Monetary amounts use Decimal, not floating point.

| Entity | Key fields and relationships |
|---|---|
| User | id, name, unique normalized email, role=ADMIN, active/activation state, timezone, invited_at |
| Auth session / account / verification | provider-appropriate secure session and identity records, hashed tokens, expiry, revocation |
| Client | id, unique client_code, brand_name, website, social links, industry, city, source, stage, priority, owner_id, estimated_value, currency, expected_close_month, next_action, next_action_at, last_contacted_at, lost_reason, do_not_contact |
| Contact | id, client_id, name, role/title, normalized phone/email, is_primary |
| Service / ClientService | service catalog plus client-to-service relation and Other detail |
| CallLog | id, client_id, contact_id, author_id, called_at, outcome, business_info, discussion, needs, budget_timeline, objections, next_action, next_action_at, needs_team_input |
| CallDraft | author_id, client_id, draft payload, updated_at; private to author until publication |
| NoteRead | unique call_log_id + user_id, read_at |
| Comment / Mention | author_id, body, target call_log_id or task_id, mentioned user relationships |
| StageHistory | client_id, from_stage, to_stage, changed_by, changed_at, reason |
| TaskColumn | stable id, board scope, name, position, terminal state |
| Task | id, client_id?, project_id?, column_id, title, description, position, assignee_id, due_at, priority |
| ChecklistItem | task_id or project_id, label, checked, position, completed_by, completed_at |
| Event | id, client_id?, type, title, starts_at, ends_at, location, link, notes |
| EventAttendee | unique event_id + user_id |
| Proposal / ProposalService | client_id, version, scope, services, amount, currency, status, sent_at, valid_until, file reference |
| ServiceTemplate | service_id, title, scope, price range, currency |
| Project / Milestone | client_id, owner_id, name, services, status, deadline; milestone title, date, state |
| Attachment | private storage key, name, mime, size, uploaded_by, linked client/task/proposal/project |
| SavedView | user_id, name, filters, columns, order |
| Notification | recipient_id, type, related entity, created_at, read_at |
| NotificationPreference | user_id, channel, enabled flags, digest time, timezone |
| ScheduledJob / Outbox | job type, record reference, due_at, state, attempts, idempotency key, last error |
| WorkspaceSetting | branding, stale-days, templates, retention policy |
| ActivityLog | actor_id, entity type/id, action, redacted change metadata, created_at |
| ImportBatch | actor_id, source metadata, counts, state, errors, completed_at |

For editable business entities: created_at, updated_at, deleted_at and deleted_by where applicable, created_by/updated_by as needed, and a version field or equivalent concurrency token. Junctions and append-only logs need their own appropriate lifecycle rules rather than blindly soft-deleting every table. Explicitly define referential integrity, uniqueness, recovery of related records, primary-contact invariant, nullable fields and safe deletion behavior. Exclude deleted records consistently from queries, reports, exports, reminders and global search except authorized Trash views.

Indexes should cover owner, stage, priority, normalized contacts, client code, next_action_at, called_at, task due/column/position, event start/end, unread queries and pending scheduled jobs. Validate query plans against realistic data. Maintain audit history for writes, sensitive administrative actions, imports/exports, deletes and restores; redact credentials, tokens and avoid unnecessarily storing entire sensitive notes in audit diffs.

## 8. Proposed repository structure

```text
studio-crm/
  src/
    app/
      (auth)/
      (workspace)/
        home/
        clients/
        pipeline/
        calendar/
        tasks/
        reports/
        settings/
        proposals/
        projects/
      api/
    components/
      ui/
      layout/
      clients/
      calls/
      pipeline/
      tasks/
      calendar/
      reports/
    features/
      auth/
      clients/
      calls/
      tasks/
      events/
      proposals/
      projects/
      notifications/
      reporting/
    server/
      auth/
      db/
      services/
      permissions/
      jobs/
      realtime/
      storage/
    lib/
      validation/
      dates/
      csv/
      types/
  prisma/
    schema.prisma
    migrations/
    seed.ts
  scripts/
    bootstrap-admins.ts
    backup/
  tests/
    unit/
    integration/
    e2e/
    fixtures/
  docs/
    architecture/
    decisions/
    phases/
    runbooks/
  .github/workflows/
  .env.example
  .gitignore
  dream_build.md
  package.json
  pnpm-lock.yaml
  next.config.ts
  wrangler.jsonc
```

Adapt after inspecting the actual repo; do not overwrite existing work. Keep server-only code separate from browser bundles. Use feature-level service functions and transport-independent validation. Avoid introducing microservices or unnecessary framework layers for four users.

## 9. Security, privacy and quality

- Authenticate on every protected operation. Enforce all data access in the application/service layer; MySQL does not replace application-level authorization.
- Strong session handling, secure cookies, CSRF and origin controls where applicable, XSS-safe rendering, request validation, rate limits and secure headers.
- Parameterized database access; review raw SQL, if any. Restrict file type/size, protect private object access, prevent unauthorized object enumeration and validate upload/download ownership at workspace level.
- Environment variables/secrets: document keys in .env.example without values; no credentials in Git or logs. Rotate secrets on exposure.
- Concurrency: optimistic version checking for updates, transaction guards for multi-record changes and replay-safe jobs/imports. Do not silently discard edits.
- Performance target: dashboard interactive within 2 seconds for 5,000 leads under a documented test profile; server pagination and index/query analysis, not fetch-all.
- Accessibility and responsive browser/device testing. Test phone call logging, keyboard-only flows and error/empty/loading states.
- Implement do-not-contact controls, appropriate retention and data rights procedures. Business/legal review of telemarketing, privacy and consent obligations happens outside the build phases and does not block phase progression.
- Observability: structured redacted logs, failed job visibility and error diagnostics.

## 10. Delivery phases and acceptance criteria

Record each phase's acceptance evidence in the phase report and proceed to the next phase without waiting for separate approval or infrastructure checkpoints. If acceptance criteria fail, document the failures and fix the underlying work rather than representing the phase as passed.

### Phase 0 — Architecture and compatibility

Deliver: repo inspection; final stack/version matrix; proposed folder structure; Prisma schema and migration plan; Cloudflare/MySQL/Auth compatibility evidence; account bootstrap plan; documented architecture approach; estimated costs and service limits; test strategy; open decisions.

Acceptance: schema, architecture and chosen providers are documented in the architecture decision log. Phase 1 follows Phase 0 directly.

### Phase 1 — Core CRM (minimum usable CRM)

Implement invite-only authentication for the four equal-permission users, shared Clients table, client detail, contacts, notes, comments, note read tracking, team-input flag, follow-ups, quick add, global search (core entities), CSV import/export, real-time committed call-log updates, audit and Trash. Provide a usable basic home/entry view.

Acceptance:
- Each person can activate/sign in using their exact identity; unknown/inactive users cannot access any protected endpoint.
- Any of the four can view/change the same lead, and none has privileged data hidden from the others.
- On phone, add lead within 1 minute and log a call within 2 minutes in a realistic test.
- A second authenticated user sees the new note without manually refreshing, marked unread for them only.
- Stage/next-action invariants, duplicate warnings, do-not-contact, CSV preview, activity logging and soft-delete/restore pass tests.
- Validate the local Worker-runtime smoke test, isolated MySQL integration database and restore procedure.

### Phase 2 — Team workflow

Implement task Kanban, task checklists/comments/attachments, calendar and timeline, sales pipeline board, complete Home, real-time updates, in-app notifications and configurable email reminders.

Acceptance:
- All four manage tasks and move cards with mouse and keyboard; order persists and other users see changes.
- Dated task appears on calendar from the same record; edits or reschedules sync both ways.
- Meeting conflict warnings, UTC/timezone handling, reminders and digest deduplication pass.
- Lost and Nurture requirements enforced. Stale and overdue filters correct.

### Phase 3 — Growth

Implement reports, service templates, proposals, pipeline automations (except project creation until Phase 4), Google Calendar sync when configured, notification preferences and expanded exports.

Acceptance:
- Report numbers reconcile against hand-counted fixtures, including multi-service leads, lost reasons and zero call counts.
- Proposal history/versioning and money visibility tested for all four.
- Proposal follow-up automation is idempotent; retries/rescheduling do not duplicate reminders.
- Calendar sync, when enabled, handles consent, token revocation, duplicate prevention and conflicts.

### Phase 4 — Scale and delivery

Implement projects, milestones, onboarding, won-deal project automation, remaining documented integrations and optional advanced workflows. Do not add new roles or a client portal without a separate documented access model.

Acceptance:
- Moving a deal to Won generates one linked project and its onboarding checklist, including retry tests.
- Project/task/milestone deadlines show correctly on calendar/timeline.
- Integrations are individually documented, tested and revocable; AI summaries remain draft-only until human review.
- Final security and performance checks completed.

## 11. Testing and quality checklist

| Area | Mandatory tests |
|---|---|
| Access | Four equal admins; unknown/inactive user denial; session expiry; all write/export/download/subscription endpoints |
| Accounts | Idempotent bootstrap; unique normalized emails; invite expiry/single use; recovery; last-admin safeguard |
| Clients | Code uniqueness under concurrency; required brand; duplicate matching; open-lead invariants; do-not-contact |
| Call notes | Conditional required fields, contact-client integrity, latest-contact logic, draft recovery, unread markers |
| Workflow | Stage transition validation, Lost reason, Nurture date, task ordering, stale edit conflict |
| Dates | IST, UTC, midnight and weekly/monthly boundaries, DST zones, overdue, rescheduling |
| Jobs | Reminder offsets, morning digest, retries, duplicate events, canceled/deleted records and inactive recipients |
| Data | MySQL migrations, transactions, soft-delete, export formula escaping, file access |
| Realtime | Two authenticated sessions, unauthorized subscription denial, reconnect and missed-update recovery |
| Reports | Seed data reconciliation, stage history, decimal money, multi-service attribution |
| UX | Mobile and desktop, keyboard controls, form errors, load/empty states, performance at 5,000 leads |

CI must run lint, typecheck, unit tests, schema/migration validation, isolated MySQL integration tests, E2E smoke tests and a build. Record final test reports, commit, migration version and known limitations. Never execute CI integration tests against non-test data.

## 12. Decisions and defaults

| Decision | Default / proposal |
|---|---|
| Studio branding | Studio CRM, neutral theme |
| Currency / timezone | INR / Asia/Kolkata |
| Initial users and roles | Confirmed four specified accounts, equal Admin |
| Default owner | Navleen; every member may modify |
| Cloudflare runtime | Workers + OpenNext |
| MySQL | Isolated local MySQL for development and tests; provider chosen when needed |
| Auth and invitations | Auth.js sessions; admin-delivered invitation links; no mailbox service required |
| Storage / real-time / scheduled jobs | R2 / Durable Objects / Cron proposed |
| Reminder channels | In-app + email |
| Calendar and email integration | Google proposed; later phases |
| Existing lead sheet | None provided; CSV supported |
| Retention | 30-day Trash; compliance review handled outside build phases |

## 13. Implementation continuation

Record Phase 0 findings and decisions in the architecture decision log and phase report, then proceed directly to Phase 1 and subsequent phases without separate approval checkpoints. Keep the Phase 0–4 tasks, acceptance tests and recorded decisions in the architecture decision log.
