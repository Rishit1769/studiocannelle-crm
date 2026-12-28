# Phases 2–4 report

Date: 2026-12-28. Branch `phase-2-4`. Latest migration
`20261228000006_team_growth_delivery`.

## Delivered

- Phase 2: task board, calendar and timeline, pipeline, notifications and reminders.
- Phase 3: reports, service templates, versioned proposals, CSV exports, Google Calendar sync.
- Phase 4: projects with onboarding checklist and milestones, Gmail logging,
  email templates, WhatsApp links, website enquiry endpoint, storage links,
  reviewed AI summary drafts.
- Follow-up: shadcn/ui primitives, editable studio name, stage names and Trash
  retention, in-app member management, local demo seed, architecture notes.
- Later items: time tracking, project delivery status, read-only client portal
  links, invoice and payment tracking.

## Evidence (local)

| Check | Result |
|---|---|
| Prisma schema validation, typecheck | pass |
| Lint | 0 errors, 7 earlier warnings |
| Unit | 117/117 |
| Integration (isolated MySQL) | 116/116 |
| Chromium E2E | 26/26 |
| Next and OpenNext builds | pass; Turbopack reports one file-pattern warning |
| Local workerd smoke | pass, including the cron `scheduled` handler |
| Encrypted backup/restore drill | 6 migrations, 44 tables, 63 foreign keys, pass |
| 5,000 leads | home, client list, pipeline and reports each under 100 ms (service layer) |
| 5,000 leads, dashboard in local Chromium | about 0.37 s to load |

## Not verified

- No deployment. Google, Resend and Anthropic were never called; tests use fakes.
- GitHub CI has not run on this branch.
- The 2-second target was timed on a local database and server with 5,000
  synthetic leads (no related calls, tasks or events), not on a deployment.

## Known limitations

See `docs/decisions/0001-phase-2-4.md` and `docs/runbooks/integrations.md`.

Not built: a general ledger or tax accounting (the plan excludes it) and client
sign-in, uploads or approvals.

## Spec audit and full retest (2026-12-28)

Checked `dream_build.md` v1.3 against the code and fixed these gaps:

- The app could not log in to MySQL 8.4 with a password over a non-TLS
  connection. Public key retrieval is now enabled for loopback hosts only.
- Task and follow-up reminder emails were not re-checked before sending (§6.10).
- Failed jobs and workspace-wide audit history had no screen (§9, §3.3):
  Settings → Audit history and failed jobs.
- Trashed projects and milestones could still be moved by calendar reschedule,
  and tasks and events of trashed clients could still be edited.
- Phone numbers are now click-to-call links, hidden for do-not-contact clients.
- Accessibility, phone overflow and dark-mode contrast faults; HSTS header.
- Least-privilege runtime grants (`scripts/db/runtime-grants.sql`).

| Check | Result |
|---|---|
| Prisma validation, lint (0 warnings), typecheck | pass |
| Unit / integration on MySQL 8.4.13 | 119/119, 120/120 |
| Browser tests, Next server, restricted database login | 30/30 |
| Browser tests, built Worker under `wrangler dev` | 30/30 |
| Next and OpenNext builds, local workerd smoke, backup/restore drill | pass |
| 5,000 leads, local Worker, desktop Chromium | home, clients, pipeline, reports, calendar, tasks 0.2–1.3 s |

The browser sweep checks that non-public API routes refuse anonymous callers, and
that each listed screen loads, passes automated WCAG A/AA rules and fits a
375 px screen. Automated rules do not replace a manual accessibility review.

Still not verified: any deployment, the real Google, Resend and Anthropic
services, GitHub CI, and browsers other than Chromium.
