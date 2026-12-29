# Local release candidate report — 2026-12-29

**Status: LOCAL RELEASE CANDIDATE VERIFIED — PRODUCTION VERIFICATION DEFERRED TO OWNER**

This is not a claim of production readiness. No production system, credential or configuration was accessed, and nothing was deployed, pushed or merged.

## 1. Local implementation and verification

Run on the current tree against a fresh disposable MySQL 26.7.0 on loopback.

| Gate | Result |
|---|---|
| Prisma schema validation | Pass |
| Typecheck, lint | Pass |
| Unit tests | 124/124 |
| Integration tests (real SQL) | 125/125 |
| Playwright (Chromium) | 31/31 |
| Next.js build, OpenNext Worker build | Pass |
| Local Worker smoke (`scripts/smoke/local-workerd.ts`) | Pass |
| Migrations: status and schema diff on a migrated database | 12 applied, no difference |
| Upgrade rehearsal with legacy rows (`scripts/test-db/upgrade-rehearsal.sh`) | Pass |
| Encrypted backup/restore drill | 49 tables, 12 migrations, 72 foreign keys, 42 synthetic rows; pass |
| `pnpm audit` | No known vulnerabilities |
| 5,000 leads, service calls | Home 33 ms, list 15 ms, pipeline 10 ms, reports 49 ms |
| 5,000 leads, browser (3 runs, leads only, no related records) | Home 74–94 ms, client detail 336–836 ms |

Security coverage is the existing auth, origin, permission, attachment and protected-route tests plus the dependency audit. No independent penetration test was done.

Two Playwright launches stopped before any test ran: the web-server process exited with code 143 (terminated). The cause was not identified. A standalone build passed, and later launches passed.

## 2. Real-world CSV acceptance

| File | Result |
|---|---|
| Other Mumbai | **Accepted locally**, see `REAL_CSV_ACCEPTANCE.md` |
| Malad | BLOCKED: file not found |
| Call First | BLOCKED: file not found |

## 3. Owner-managed production verification

`DEFERRED_TO_OWNER`. Follow `runbooks/owner-production-release.md` and `PRODUCTION_PREFLIGHT.md`.

## Not verified anywhere

- MySQL 8.4 (the CI version) was not rerun in this pass, and remote CI has not run.
- Live Google Calendar, Gmail and AI providers; only fakes were used.
- Non-Chromium browsers, manual accessibility review, human timing of the 30-second comprehension target.

## Decisions to confirm

The importer now applies these conversions to lead sheets. Change them before the production import if they are wrong.

- Priority `A - …` → Hot, `B - …` → Warm, `C - …` → Cold (including "Find contact first").
- Status "Not contacted" → stage New.
- Website "Not found" or "No website …" → blank.
- Two phones or emails separated by `;` → the first is primary, the second an alternate contact.
- Open leads need a follow-up date; the person importing chooses one for blank rows.
