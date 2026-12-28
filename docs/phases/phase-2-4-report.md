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

## Evidence (local)

| Check | Result |
|---|---|
| Prisma schema validation, typecheck | pass |
| Lint | 0 errors, 7 earlier warnings |
| Unit | 117/117 |
| Integration (isolated MySQL) | 113/113 |
| Chromium E2E | 25/25 |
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
- The backup drill was last run before the follow-up, which adds no migration.

## Known limitations

See `docs/decisions/0001-phase-2-4.md` and `docs/runbooks/integrations.md`.

Left out on purpose: time tracking and accounting (optional or out of scope in
the plan) and a client portal (needs its own access model first).
