# Remediation report

## Scope and implementation

Preserved Next.js/Cloudflare/OpenNext, Prisma and MySQL. No production database, deployment, remote push or account changes. Inspected Dream Build, architecture reports, schema/migration chain, source modules, CI and tests. Local source already contained Pipeline, Calendar, Tasks, Reports, Proposals and Projects. Production public route probes returned 404 for all six, plus Notes and Follow-ups, while existing reported routes return 307 and `/api/health` returns 200. This confirms deployment or routing divergence, though the precise deployed commit is unknown. Added explicit General notes and Follow-ups destinations, shared optional-client notes and version checks, completion history, client attendance and pending/upcoming filters with database-derived dashboard statistics, entry points from client detail and calendar's existing client links. General notes are included in meaningful activity and Trash.

CSV repair includes header aliases, mapping-first recovery, stale-preview guard, malformed widths, duplicate headers, date normalization, contact-label fallback, Indian phone matching, external ID uniqueness, visible preserved source details, export of import attributes, safer duplicate skipping and transaction rollback. The screenshots' headers were used to create a sanitized fixture with invented contents; original files were absent.

## Files changed

Import: `src/lib/csv/index.ts`, `src/components/clients/ImportClient.tsx`, `src/server/services/clients/import.ts`, `src/server/services/clients/export.ts`, validation schemas/normalization, Prisma schema and migrations. Workspace: `src/app/(workspace)/page.tsx`, `src/server/services/workspace/home.ts`, `src/server/services/clients/index.ts`, `src/components/clients/format.ts`, `ClientDetailClient.tsx`, `src/components/layout/nav.ts`, `sidebar-nav.tsx`, `/notes`, `/follow-ups`, `NotesClient`, `FollowUpsClient`, `CompleteFollowUp`, `src/server/services/work/notes.ts`, `pipeline.ts`, `trash.ts`, `WorkTrash.tsx`, `work-routes.ts`. Tests: unit CSV/nav, integration clients-completion/workspace, e2e clients/sweep and synthetic fixture. `.gitignore` and required reports updated. Pre-existing related auth changes were reconciled with Dream Build: restored invite-only new-account provisioning and retained legacy forced-password change for existing flagged accounts. Unrelated review files were preserved. Patched three transitive dependencies via `pnpm-workspace.yaml` and lockfile; no stack replacement.

## Data changes

- 20261229000009_import_lead_details: nullable externalLeadId unique index and JSON importedDetails on Client.
- 20261229000010_general_notes: optional-client and optional-author FK, body, version and timestamps; client hard-delete cascades and author removal sets null.
- 20261229000011_followup_completion: completion ledger with due/completed timestamps, action, client and actual actor; client hard-delete cascades.
- 20261229000012_general_note_trash: deletion timestamps/actor and index.

All additive. Existing migration 20261228000008_must_change_password was present before remediation. Retained for legacy forced-password handling; new accounts are pending invite-only. No production account state has changed. No migration against production.

See the bug, CSV, E2E, security and readiness reports for evidence and open items.

## Final local gates

122 unit, 123 integration, 30 Chromium tests passed; both production builds passed; schema validation and migration status/diff passed; 12 migrations applied with zero drift. Worker smoke and encrypted backup/restore passed (49 tables, 72 FKs, 42 populated synthetic rows). Final audit zero vulnerabilities. Screenshots and logs in ignored `test-results/remediation-evidence`. Original three CSV files missing, and authorized remote assertions and production deployment approval unavailable. See readiness report for remaining items.

## Commit and performance

Source commit `550d44f` on branch `phase-2-4`, 61 files (962 insertions / 139 deletions). Includes the existing legacy forced-change migration and UI, which were relevant to account security; original shared-password default creator was reverted to the approved invitation workflow. Pre-existing `docs/review/` was excluded. No actual CSV/credential/production information staged. Final local browser dashboard 5,000-lead profile included 1,500 contacts, 1,000 calls, 500 tasks, 250 meetings, 250 notes and 125 completions; successful navigation-through-interaction measured 401/380/382 ms. Detail status visible in 819 ms. Final restored counts and synthetic cleanup verified.

## Database outage correction

The additional isolated browser outage probe found the auth session guard reported an infrastructure error as HTTP 401. The route now propagates DB errors to its existing redacted 500 handler, retaining fail-closed access. Final browser probe returned 500 during MySQL shutdown, 0 partial rows and PENDING batch after restart, then 200 and exactly 1 persisted row on same-batch retry. Added permanent session-store-failure regression, final integration suite 123/123. Rebuilt Next and Worker and reran local Worker smoke.
