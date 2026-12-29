# End-to-end and automated test report

**Current local verification: passed.** Final test run 2026-12-29. All database and browser operations used synthetic records in a fresh loopback-only isolated MySQL 26.7.0 database. Cloudflare Worker smoke used a separate disposable password-protected database login. Production was never used as a test target.

## Final gates

| Command / gate | Actual result |
|---|---|
| `pnpm prisma:generate` and `pnpm prisma:validate` | PASS, both Prisma clients generated and schema valid |
| `pnpm typecheck` | PASS |
| `pnpm lint` | PASS, no reported errors or warnings |
| `pnpm test:unit` | PASS 122/122, 20 files (baseline 119/119) |
| `pnpm test:integration` | PASS 123/123, 16 files, 22.58 seconds, real MySQL (baseline 120/120) |
| `pnpm exec prisma migrate status` | PASS, 12 migrations applied, database up to date |
| `pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` | PASS, no difference detected |
| `pnpm build` | PASS, Next.js production build, existing Turbopack broad WASM file-pattern warning |
| `pnpm cf:build` | PASS, OpenNext Worker generated |
| `pnpm test:e2e` | PASS 30/30 Chromium, 1.3 minutes, final build on loopback port 3105 |
| `pnpm exec tsx scripts/smoke/local-workerd.ts` | PASS local Worker production adapter, guarded migrations, HTTP, auth, transaction, concurrent IDs, R2, Durable Object realtime, cron and revocation |
| `pnpm exec tsx scripts/backup/local-drill.ts` | PASS encrypted backup/restore (49 tables, 12 migrations, 72 FKs; 42 synthetic rows including new entities) |
| `pnpm exec tsx tests/e2e/helpers/dashboard-performance.ts` | PASS three 5,000-lead desktop Chromium dashboard interaction trials: 401, 380, 382 ms; detail stage/next action visible after 819 ms |
| `pnpm audit --json` | PASS 0 vulnerabilities, all severities |
| `git diff --check` | PASS |

Test URL variables were explicitly scoped to `_test` databases for Prisma migration, Next runtime and Hyperdrive local binding. The Playwright config now rejects remote external application URLs and validates the runtime DB using the existing guard. The underlying local MySQL service was stopped; a sandboxed isolated initialization failed with SIGSEGV, then approved fresh temporary MySQL data directory/port 3339 worked. No existing data directory or credential was modified. An earlier failed browser test left a synthetic admin, triggering a correct last-admin isolation assertion. Created a new empty test database rather than deleting an existing database.

## Acceptance scenarios

| Scenario | Result and actual evidence |
|---|---|
| A — CSV | Synthetic screenshot-shaped fixture imported one row; metadata and external ID persisted; duplicate external ID rejected; two concurrent commits imported exactly one row; invalid width/date/phone and repeat import skip assertions passed. Real-browser import test corrected unmapped required brand, manually remapped contact, verified stale mapping disables commit, preview/confirmation/result, repeated new batch skipped duplicate, offline submission retried successfully. Original three real files BLOCKED — absent. |
| B — Client lifecycle | Mobile lead creation under one minute; second admin edits, original admin sees edits. Call workflow private draft, unread, refresh and history passed. Imported client notes persisted after refresh, complete-and-schedule follow-up produced history and next action visible through actual calendar API. Activity/audit, status, validation and CAS tested in real DB integration. |
| C — Shared workspace | Exact four pinned identities activated with unique synthetic credentials and share same client via authenticated APIs. Two-user browser notes, calls, tasks, follow-up and calendar visibility verified; activity attribution and stale-edit conflict tested. Legacy forced-password-change flow verifies blocked workspace, session revocation and new unique password; new members use invitations. |
| D — Trash | Browser moves imported client to Trash as another admin, restores and confirms related note, next action and completion history persist. General note soft-delete/restore and cascade FKs tested in SQL integration. Existing Trash restrictions, permanent purge and R2 tests pass. |
| E — Failures | Parser empty, malformed, size and row limits, quoted/multiline, BOM, duplicate headers, missing brand mapping, invalid date/phone; server invalid website/DNC, invalid rows, duplicate override/skip, same batch retry, concurrent imports and stale updates; anonymous, unknown/inactive/expired sessions and cross-origin requests denied; browser offline retry. Worker forced invalid/stale update asserts transaction rollback. Backup drill forced rollback and invalid FK prove persistence constraints. Actual disposable MySQL shutdown during browser import returned HTTP 500, left zero partial clients and a pending batch, and same-batch retry after restart returned HTTP 200 with one persisted record. Permanent integration regression validates session-store failure classification. |
| F — Navigation | Sweep tests 25 screen paths on desktop/light, 375 px mobile/light, desktop/dark. All 75 route screenshots synthetic. Automated WCAG A/AA axe, route loading, horizontal overflow, and console checks passed; sweep excludes known realtime transport warnings. Keyboard-only navigation and quick-add flow pass. Manual review across additional devices/browsers not performed. |

## Earlier failures and corrections

- Initial Playwright managed server startup exited 143. Explicit production build and loopback external Next server succeeded.
- First browser full pass 22/30: fixed hardcoded test origin (2 tests), ambiguous alert locator, definition-list semantics (3 accessibility checks), Trash heading expectation, and broken pending-invite flow caused by pre-existing shared-password provisioning.
- Second full pass 29/30: new import workflow assertions passed, fixture cleanup failed because a manual preview batch ID was not tracked. Recorded the batch and scoped cleanup to synthetic actor's batches. Final full run 30/30.
- Unit baseline 119/119. First expanded integration run 121/122 caught legitimate `(+91)` formatting. Corrected phone pattern; subsequent integration runs 122/122. Auth last-admin failure after an earlier browser test was caused by leftover synthetic fixture, resolved via fresh guarded database. No existing test assertions removed or weakened.

## Evidence

Local ignored evidence directory `test-results/remediation-evidence/` contains final `playwright.log`, `integration.log`, `next-build.log`, `cloudflare-build.log`, `workerd.log`, `backup-restore.log`, `dependency-audit-summary.json`, `dashboard-performance.json`, `db-outage.log`, `db-outage-probe.ts.txt` and `screenshots/` (75 screen images plus synthetic follow-up history). No real CSV contact information or production credentials included. Security and source checks are in `SECURITY_AUDIT.md`; all production verification and original file acceptance remain separate blockers.

## Browser performance profile

The explicit guarded probe seeded 5,000 leads, 1,500 contacts, 1,000 calls, 500 tasks, 250 meetings, 250 notes and 125 completed follow-ups on the final local application. Chromium viewport 1440×900. Three authenticated page navigations timed through successful Quick add menu interaction were 401/380/382 ms, all below 2 seconds. Stage and current next action were visible after 819 ms on client detail (visibility proxy rather than a measured human decision). This is a warm local test profile, not deployed performance. All synthetic rows were removed; read-only final counts for User, Client, ImportBatch, GeneralNote, FollowUpCompletion were zero.

Source commit: `550d44f` on `phase-2-4`; final focused auth-outage correction is documented in the follow-up commit history.

## Actual database interruption

The isolated MySQL server on port 3339 was gracefully shut down after a valid preview. Initial probe correctly denied the commit but returned HTTP 401 because `getSessionFromRequest` caught and converted infrastructure errors to null. Changed session verification to propagate infrastructure errors while preserving 401 for absent/invalid sessions. Final probe: HTTP 500, same-batch Retry button visible, database restarted directly, verified batch PENDING and 0 partial clients; retry HTTP 200, exactly 1 client persisted. A new integration regression simulates unavailable session lookup and verifies no preview batch is created and retry succeeds. Full integration 123/123. Both builds and final built Worker smoke passed again.
