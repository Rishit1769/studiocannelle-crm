# Studio CRM — Dream Build
**Version:** 1.1
**Status:** APPROVED (by Rishit Singh)
**Date:** 27 December 2026

## 1. Developer operating instructions

This document is the product, architecture and phased delivery specification for a private CRM for a four-person creative studio. It supersedes the earlier three-user, Supabase/PostgreSQL/Vercel design. Read it completely before making any changes.

- Start with Phase 0 only: inspect the existing repository (if any), propose a folder structure, Prisma schema and migration plan, deployment topology, account bootstrap and acceptance tests. Present the decisions requiring approval, checkpoint the work and enter the FORCE blocked state using the mandatory protocol in Section 1.1.
- Proceed one phase at a time. Do not start the next phase until the preceding phase passes its acceptance criteria and the owner explicitly approves closure and continuation. Use the FORCE blocked-state protocol at every pending human approval gate.
- Do not substitute the confirmed stack, add paid services, change the fundamental data model, or activate external integrations without explicit approval.
- Build production-quality functionality, not a static UI mockup. Do not claim functionality is complete unless implemented and tested.
- Use fake demo clients, contacts and call data. The four real account identifiers are the only approved initial production identities; never put real client data or credentials in seed fixtures.
- Work in Git with focused commits. Never push secrets, client data, database dumps or production configuration containing sensitive values. Maintain an architecture decision log, phase reports, test evidence and a setup/deployment runbook.
- Ask before destructive database operations, production deployments, sending real emails or creating billable resources.

### 1.1 Mandatory FORCE execution and approval-gate protocol

FORCE is the execution orchestrator for this build. A conversational "stop", a request for approval in chat, or simply returning from an agent session is not a valid human-approval checkpoint. FORCE has no separate waiting-for-human-approval plan state; per the reported behavior of `launch.ts:826–836`, an unindented `BLOCKED:` line in the current run's `PROGRESS.md` causes FORCE to enter the `blocked` state and exit the loop. Without that checkpoint, an early return can be classified as interrupted.

**Before each mandatory owner approval gate:**

1. Finish only the currently authorized work. Save the proposal, decision list, phase report, acceptance-test evidence and outstanding issues as applicable. Persist the actual working status and artifacts in the FORCE-managed progress record; never claim that unexecuted tests, plan review, coverage or implementation are complete.
2. Identify the exact `PROGRESS.md` used by the current FORCE run. Preserve its existing contents and use its established logging format. Write a standalone plain-text line beginning at column one with the literal uppercase prefix `BLOCKED:` and a specific reason, approval requirement and next permitted action. Do not put the marker in a Markdown list, quote, fenced code block, or only in the assistant response.
3. Verify the marker was actually saved to the correct progress file. Present the saved proposal and the decision(s) required from the owner, then return control to FORCE. Do not begin the next phase, continue the execution loop, or repeatedly resume while approval is pending. The expected outcome is `blocked`, not `interrupted` or an artificial completion.
4. Upon explicit owner approval, record the decision, its scope and any amendments in the progress/decision log. Use FORCE's supported unblock/resume workflow, ensuring the resolved active blocker is cleared from the parsed progress record without erasing its historical audit trail. Verify that no other unresolved blocker exists. Resume only the approved work. If approval is missing, partial, rejected or ambiguous, retain or update the active blocker.
5. Treat FORCE plan lifecycle requirements as independent from administrative approval: perform genuine full plan review and coverage before an active plan, and enter `ready_for_verification` only when the applicable FORCE requirements are truly satisfied. Never manipulate plan states, fabricate coverage, mark incomplete work done or bypass acceptance gates merely to keep the loop running.

Use this exact initial marker as an example of the required plain-text format in the actual progress file (not inside backticks):

```text
BLOCKED: PHASE-0 OWNER APPROVAL REQUIRED — architecture, Prisma schema, MySQL hosting/connectivity, auth, providers, costs and Phase 1 scope await explicit approval. Do not begin Phase 1 until the owner approves and FORCE is unblocked.
```

At subsequent gates, replace the phase label and reason with the applicable approved scope and outstanding decision, for example:

```text
BLOCKED: PHASE-1 CLOSURE APPROVAL REQUIRED — acceptance evidence is recorded; owner must approve closure and explicitly authorize Phase 2.
```

Apply the same mechanism when an unresolved technical blocker or required authorization prevents further progress, including unapproved paid services, infrastructure changes, real email delivery, destructive migrations or production deployment. If safe authorized work remains, finish that work before marking the run blocked. Do not bypass an approval by interpreting a resume request alone as authorization.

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
- Bootstrap exactly these four user identities through an idempotent production provisioning command. Normalize email addresses to lowercase; enforce unique identity. No automatic access for other email addresses or simply for belonging to the domain.
- Provision accounts as pending until verified/activated through a secure invitation flow. Prefer a single-use, expiring invitation link and password setup with secure hashing or an approved identity provider.
- Never preset shared passwords, invent working email credentials, commit secrets or send invite emails during seed/test runs.
- Provide secure sign-in, sign-out, account recovery, session expiry and session revocation. Rate-limit authentication and recovery endpoints.
- Proposed authentication: Auth.js with a runtime-compatible provider/session implementation; confirm secure activation, account recovery and worker runtime compatibility in Phase 0. Use verified email ownership and approved mail delivery before email invitations are enabled.
- The addresses above are CRM login identities. This spec does not create email inboxes, aliases, MX records or a mailbox service; the studio must confirm domain ownership and mail delivery separately.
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

All APIs, Server Actions, uploads, downloads, exports and real-time subscriptions must enforce authentication and active admin membership server-side. Do not rely on hiding buttons or client-side checks. Owner and assignee filters are convenience views, not security boundaries. No additional roles are implemented unless separately approved.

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

### 4.2 Proposed implementation choices, pending Phase 0 validation

| Layer | Proposal |
|---|---|
| Cloudflare runtime | Workers + OpenNext adapter; static assets through the supported deployment pipeline |
| Database connectivity | Cloudflare Hyperdrive or another approved Worker-compatible connection design, with Prisma's supported MySQL driver/adapter |
| MySQL hosting | External managed MySQL or studio-operated MySQL server; provider not yet chosen |
| Authentication | Auth.js or a secure, supported equivalent approved by the owner |
| Private files | Cloudflare R2, private bucket with authorization-controlled short-lived access |
| Scheduled work | Cloudflare Cron Triggers; durable job/reminder state in MySQL |
| Real-time | Authenticated WebSockets coordinated through Durable Objects; fallback revalidation if needed |
| Email | Approved transactional mail provider, e.g. Resend, subject to cost/domain verification |
| Package manager | pnpm |
| Tests | Vitest, Playwright, real MySQL integration tests |
| CI/CD | GitHub Actions, Cloudflare deployment tooling |
| Quality | ESLint, formatting, type checking, structured logs, health checks |

These proposals are not verified compatible merely by being listed. Before building Phase 1, consult current official Cloudflare, OpenNext, Prisma, MySQL, Auth.js and calendar documentation. Demonstrate a deployed Worker smoke test against an isolated MySQL database (read/write/transaction), session verification, and migration from a controlled runner. Confirm support for driver, runtime flags, connection pooling, TLS, database network access and migration workflow. Check current quotas, commercial terms and costs for every service, including calendar licensing. Do not replace MySQL with a different database or run a publicly exposed database as a shortcut. If the combination is blocked, present an alternative Cloudflare deployment topology for approval; do not silently change stack.

### 4.3 Boundaries

Browser → authenticated Next.js application on Cloudflare → validated service layer → Prisma → MySQL.

The application also uses approved private file storage, a real-time channel and a scheduled reminder worker. Workers must not depend on a writable persistent filesystem, long-running in-process timers or a conventional always-on Node server. Keep migrations and backup jobs in a suitable controlled execution environment. Never ship database credentials to the browser. MySQL remains the authoritative source of records; caches and WebSocket events are not authoritative.

Use separate development, staging and production environments with isolated databases and storage. Maintain reproducible dependency versions and environment configuration. Use least-privilege runtime database credentials distinct from migration and backup credentials.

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

Timeline: horizontally grouped client deadlines and milestones. Use a custom accessible or appropriately licensed view if the required FullCalendar timeline feature is paid; do not purchase a licence without approval.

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

Define connect rate as connected outcomes / eligible call attempts; proposed connected outcomes are Call back, Interested, Meeting booked and Not interested, subject to business approval. Explicitly distinguish "meeting booked" call outcome from actual meeting records. Weekly periods and reporting dates use the selected timezone; money uses decimal arithmetic, with currencies grouped unless an approved conversion policy exists.

### 6.10 Notifications and automation

Provide in-app inbox, unread badge, mark read and preferences. Notify relevant users on mention, assignment, team-input flag and won deal; do not send sensitive content unnecessarily in email. Daily digest per active user. Use transactional outbox or equivalent durable job state; stable idempotency keys, delivery attempts, backoff, deduplication and observability. Jobs must re-check current record state before delivering stale reminders.

Later integrations: Google Calendar two-way sync, Gmail logging, email templates, WhatsApp click-to-chat, website enquiry form creating leads, storage links and human-approved AI drafts of call-note summaries. Obtain approval for each provider and required OAuth scopes; support disconnect/revocation. Never send marketing or outreach automatically without an approved policy and applicable consent/legal checks.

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
- Environment variables/Cloudflare secrets: document keys in .env.example without values; no production credentials in Git or logs. Rotate secrets on exposure.
- Concurrency: optimistic version checking for updates, transaction guards for multi-record changes and replay-safe jobs/imports. Do not silently discard edits.
- Daily encrypted backups using chosen MySQL hosting/backup workflow; restricted access and at least one tested restore before launch. Agree retention and recovery objectives in Phase 0.
- Performance target: dashboard interactive within 2 seconds for 5,000 leads under a documented staging test profile; server pagination and index/query analysis, not fetch-all.
- Accessibility and responsive browser/device testing. Test phone call logging, keyboard-only flows and error/empty/loading states.
- Before any live outreach, obtain a business/legal review of applicable local telemarketing, privacy/data-protection and consent obligations (including Indian TRAI and DPDP obligations if applicable). Implement do-not-contact controls, appropriate retention and data rights procedures. This is a compliance gate, not a legal determination.
- Observability: structured redacted logs, failed job visibility, error alerts, uptime/health check and a deployment rollback procedure.

## 10. Delivery phases and acceptance gates

All phase boundaries are mandatory human approval checkpoints. Once the current phase's acceptance evidence is recorded, persist a `BLOCKED:` line in the active FORCE `PROGRESS.md` as specified in Section 1.1, then return control. This applies to Phase 0 approval, each phase closure/authorization of the following phase, and final release approval. If acceptance criteria fail, document the failures and fix only authorized work; mark genuinely unresolved dependencies as blocked rather than representing the phase as passed.

### Phase 0 — Architecture, approvals and compatibility

Deliver: repo inspection; final stack/version matrix; proposed folder structure; Prisma schema and migration plan; Cloudflare/MySQL/Auth compatibility evidence; account bootstrap plan; approved hosting/network/backup approach; estimated costs and service limits; test strategy; open decisions.

Gate: developer approves schema, architecture, chosen providers and deployment spend. After delivering the proposal and evidence available within authorized scope, write the Phase 0 `BLOCKED:` marker to the current FORCE-managed `PROGRESS.md` (Section 1.1) and stop in the blocked state. No implementation phase begins automatically.

### Phase 1 — Core CRM (minimum launch)

Implement invite-only authentication for the four equal-permission users, shared Clients table, client detail, contacts, notes, comments, note read tracking, team-input flag, follow-ups, quick add, global search (core entities), CSV import/export, real-time committed call-log updates, audit and Trash. Provide a usable basic home/entry view.

Acceptance:
- Each person can activate/sign in using their exact identity; unknown/inactive users cannot access any protected endpoint.
- Any of the four can view/change the same lead, and none has privileged data hidden from the others.
- On phone, add lead within 1 minute and log a call within 2 minutes in a realistic test.
- A second authenticated user sees the new note without manually refreshing, marked unread for them only.
- Stage/next-action invariants, duplicate warnings, do-not-contact, CSV preview, activity logging and soft-delete/restore pass tests.
- Validate deployment smoke tests, isolated staging database and restore procedure. If Phase 1 is deployed for real use before later phases, only expose completed functionality.

### Phase 2 — Team workflow

Implement task Kanban, task checklists/comments/attachments, calendar and timeline, sales pipeline board, complete Home, real-time updates, in-app notifications and email reminders (only after provider approval).

Acceptance:
- All four manage tasks and move cards with mouse and keyboard; order persists and other users see changes.
- Dated task appears on calendar from the same record; edits or reschedules sync both ways.
- Meeting conflict warnings, UTC/timezone handling, reminders and digest deduplication pass.
- Lost and Nurture requirements enforced. Stale and overdue filters correct.

### Phase 3 — Growth

Implement reports, service templates, proposals, pipeline automations (except project creation until Phase 4), Google Calendar sync if approved, notification preferences and expanded exports.

Acceptance:
- Report numbers reconcile against hand-counted fixtures, including multi-service leads, lost reasons and zero call counts.
- Proposal history/versioning and money visibility tested for all four.
- Proposal follow-up automation is idempotent; retries/rescheduling do not duplicate reminders.
- Calendar sync, if approved, handles consent, token revocation, duplicate prevention and conflicts.

### Phase 4 — Scale and delivery

Implement projects, milestones, onboarding, won-deal project automation, remaining approved integrations and optional advanced workflows. Do not add new roles or a client portal without a separate approved access model.

Acceptance:
- Moving a deal to Won generates one linked project and its onboarding checklist, including retry tests.
- Project/task/milestone deadlines show correctly on calendar/timeline.
- Integrations are individually approved, tested and revocable; AI summaries remain draft-only until human review.
- Final security, performance, backup, restore and release checks completed.

## 11. Testing and release checklist

| Area | Mandatory tests |
|---|---|
| Access | Four equal admins; unknown/inactive user denial; session expiry; all write/export/download/subscription endpoints |
| Accounts | Idempotent bootstrap; unique normalized emails; invite expiry/single use; recovery; last-admin safeguard |
| Clients | Code uniqueness under concurrency; required brand; duplicate matching; open-lead invariants; do-not-contact |
| Call notes | Conditional required fields, contact-client integrity, latest-contact logic, draft recovery, unread markers |
| Workflow | Stage transition validation, Lost reason, Nurture date, task ordering, stale edit conflict |
| Dates | IST, UTC, midnight and weekly/monthly boundaries, DST zones, overdue, rescheduling |
| Jobs | Reminder offsets, morning digest, retries, duplicate events, canceled/deleted records and inactive recipients |
| Data | MySQL migrations, transactions, backup/restore, soft-delete, export formula escaping, file access |
| Realtime | Two authenticated sessions, unauthorized subscription denial, reconnect and missed-update recovery |
| Reports | Seed data reconciliation, stage history, decimal money, multi-service attribution |
| UX | Mobile and desktop, keyboard controls, form errors, load/empty states, performance at 5,000 leads |

CI must run lint, typecheck, unit tests, schema/migration validation, isolated MySQL integration tests, E2E smoke tests and production build. No deployment merely because compilation passes. Record final test reports, release commit, migration version, rollback instructions and known limitations. Never execute CI integration tests against production.

## 12. Decisions pending owner approval

| Decision | Default / proposal |
|---|---|
| Studio branding | Studio CRM, neutral theme |
| Currency / timezone | INR / Asia/Kolkata |
| Initial users and roles | Confirmed four specified accounts, equal Admin |
| Default owner | Navleen; every member may modify |
| Cloudflare deployment | Workers + OpenNext, validate first |
| MySQL hosting and networking | Pending: select provider or studio server and secure connection |
| Auth, invitations and mail delivery | Pending compatibility, ownership and provider validation |
| Storage / real-time / scheduled jobs | R2 / Durable Objects / Cron proposed; validate and approve costs |
| Reminder channels | In-app + email; email only after approval |
| Calendar and email integration | Google proposed; later phases |
| Existing lead sheet | None provided; CSV supported |
| Retention, backups, compliance | 30-day Trash; approve backup retention, recovery objectives and legal review |
| Initial production URLs | Pending studio domain and DNS decisions |

## 13. First response required from the implementation agent

Do not start coding Phase 1. Return a Phase 0 proposal with:
1. Repository findings and proposed folder structure.
2. Exact dependency/runtime choices and any compatibility blockers, backed by current official documentation and a practical isolated smoke-test plan.
3. Proposed Prisma schema and ordered migration plan; indexes, constraints and transaction boundaries.
4. Secure provisioning plan for the four equal-admin CRM identities; do not create mailbox accounts.
5. Cloudflare topology, MySQL provider/connectivity options, storage, authentication, real-time and reminder architecture.
6. Estimated running costs and unresolved paid-service/licence choices.
7. Phase 1 task breakdown, acceptance test list and approval decisions.

Before returning the Phase 0 proposal, save the proposal, decision requirements and actual progress in the current FORCE run. Write and verify the following standalone line in the active `PROGRESS.md`:

```text
BLOCKED: PHASE-0 OWNER APPROVAL REQUIRED — architecture, Prisma schema, MySQL hosting/connectivity, auth, providers, costs and Phase 1 scope await explicit approval. Do not begin Phase 1 until the owner approves and FORCE is unblocked.
```

Return control to FORCE, expecting the run to be `blocked` rather than `interrupted`. Do not start implementation, mark the plan verified, or resume the run automatically. The owner must explicitly authorize the next phase, and the agent must follow the supported resume procedure in Section 1.1.
