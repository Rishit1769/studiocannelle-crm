# Production readiness

**Production verification DEFERRED_TO_OWNER — deployment prohibited.**

Local release scope is separate from real-world CSV acceptance. See `FINAL_REQUIREMENTS_RECONCILIATION.md`, `REAL_CSV_ACCEPTANCE.md`, `PRODUCTION_PREFLIGHT.md` and `runbooks/owner-production-release.md`.

Local code remediation, builds and all applicable automated local gates passed: 124 unit, 125 integration, 31 Chromium, Worker smoke, backup/restore, no schema drift and zero dependency advisories. Two of three real CSV files are missing, deployed missing module routes return 404, remote deployment state not authenticated, and existing production account state is unverified. The conflicting provisioning code was repaired locally. No production modifications or push done. Historical production HTTP checks were from the prior accepted baseline; no new production checks were performed.

## Release checklist (owner approval required before deployment)

1. Supply all three real fixtures privately in ignored `test-data/`; verify every row, review row-specific errors/duplicate choices, rerun imports on isolated DB and reconcile counts. Do not import into production during acceptance.
2. Review any previously flagged production accounts with owner authorization; verify account activation/recovery and exact four active identities without changing any production credentials unless authorized.
3. Run schema and migration validation, complete integration/E2E/Worker/restore/security gates and reconcile traceability. Verify current production revision and approved infrastructure configuration securely. Production Hyperdrive identifier and private R2 bucket binding must be supplied through authorized configuration; tracked placeholder is not deployable as-is.
4. After owner approval only, create a verified encrypted backup and confirm rollback target (previous Worker version). Run `pnpm install --frozen-lockfile`, `pnpm prisma:validate`, `pnpm build`, `pnpm cf:build`; use the controlled migration runner with approved migration credentials from secret store and `pnpm exec prisma migrate deploy`, followed by `pnpm exec prisma migrate status`. Migrations 09–12 are additive; migration 08 pre-existed and retains legacy forced-change support. Never display URLs or passwords.
5. Owner-approved deployment using configured Cloudflare environment and known previous Worker version. Verify health, login, authenticated navigation and read-only checks after deployment. Production test data prohibited.

## Rollback

Before any production deploy, record Worker version, migration status and encrypted backup/restore evidence. If app smoke fails, revert Worker to previous approved version through Cloudflare rollback. Additive columns/tables can remain; old app need not read them. Do not reverse migrations by destructive drop or restore onto production without explicit authorization and assessed data loss. Pause new writes if schema compatibility or data integrity fails and use a forward corrective migration or separately approved restore. See `docs/runbooks/staging-smoke.md`, `backup-restore.md`, and `auth-setup.md`.

Local source commit `550d44f` on `phase-2-4` contains the remediation including the reconciled account flow. Pre-existing unrelated review artifacts are kept outside it. No remote push or deployment.

## Genuine remaining limitations

- Malad and Call First CSVs absent; Other Mumbai accepted locally (`REAL_CSV_ACCEPTANCE.md`). Open leads require a follow-up date and an active owner.
- Historical prior-baseline production route check: `/` and `/clients`, `/clients/import`, `/calls`, `/trash`, `/settings` responded with 307; `/api/health` 200; `/calendar`, `/pipeline`, `/tasks`, `/reports`, `/proposals`, `/projects`, `/notes`, `/follow-ups` responded 404. The local build exposes all listed routes. Exact deployed revision and remote data state unknown.
- Live Google Calendar, Gmail/email and AI external providers remain unconfigured/unverified as approved optional integrations. GitHub CI has not run remotely. A 5,000-lead local browser profile with populated related data passed at 380–401 ms; deployed performance and non-Chromium/manual accessibility review are not established. Actual local database outage and same-batch import retry passed.
- Standalone calendar events of type FOLLOW_UP remain scheduled events; the completion ledger tracks explicit client next-action completion from client detail.
- Current automated results are for MySQL 26.7.0 on this host; CI is pinned to MySQL 8.4. Remote production TLS, runtime grant scope, account state and backup configuration require approved access.

## Reproducing local isolated checks

The original local database service on 3306 was stopped and left untouched. A separate MySQL instance used `/tmp/studio-crm-remediation-mysql-2`, bound to `127.0.0.1:3339` with `--mysqlx=OFF`; database `studio_remediation_acceptance_test` was fresh. If the temporary instance has been stopped, restart that exact initialized datadir using `/opt/homebrew/opt/mysql/bin/mysqld --no-defaults --datadir=/tmp/studio-crm-remediation-mysql-2 --bind-address=127.0.0.1 --port=3339 --socket=/tmp/studio-crm-remediation-mysql-2.sock --pid-file=/tmp/studio-crm-remediation-mysql-2.pid --mysqlx=OFF`. It contains disposable synthetic test schemas only. For private real CSV acceptance create a separate password-protected isolated test schema/login and supply its guarded loopback `_test` URL through `TEST_DATABASE_URL`, `DATABASE_URL`, `DIRECT_DATABASE_URL` and local Hyperdrive binding; use a fresh test-only auth secret and loopback `APP_BASE_URL`. The existing `.env` and `.env.test` files were not overwritten. Run the same gate commands listed in the E2E report against that instance.
