# Phases 2–4 report

Date: 2026-12-28. Branch `phase-2-4`. Latest migration
`20261228000006_team_growth_delivery`.

## Delivered

- Phase 2: task board, calendar and timeline, pipeline, notifications and reminders.
- Phase 3: reports, service templates, versioned proposals, CSV exports, Google Calendar sync.
- Phase 4: projects with onboarding checklist and milestones, Gmail logging,
  email templates, WhatsApp links, website enquiry endpoint, storage links,
  reviewed AI summary drafts.

## Evidence (local)

| Check | Result |
|---|---|
| Prisma schema validation, typecheck | pass |
| Lint | 0 errors, 7 earlier warnings |
| Unit | 117/117 |
| Integration (isolated MySQL) | 110/110 |
| Chromium E2E | 24/24 |
| Next and OpenNext builds | pass; Turbopack reports one file-pattern warning |
| Local workerd smoke | pass |
| Encrypted backup/restore drill | 6 migrations, 44 tables, 63 foreign keys, pass |
| 5,000 leads | home, client list, pipeline and reports each under 100 ms |

## Not verified

- No deployment. Google, Resend and Anthropic were never called; tests use fakes.
- The cron `scheduled` handler was not triggered inside workerd (its service
  code is covered by integration tests, and the Worker builds).
- GitHub CI has not run on this branch.
- The 2-second target was timed at the service layer on a local database with
  5,000 synthetic leads (no related calls, tasks or events), not in a deployed browser.

## Known limitations

See `docs/decisions/0001-phase-2-4.md` and `docs/runbooks/integrations.md`.
