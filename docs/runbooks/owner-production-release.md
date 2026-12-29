# Owner-managed production deployment and rollback

**DEFERRED_TO_OWNER. Commands below are for the owner to perform manually after approving the release.** No production infrastructure access, production credentials, production database connections, Cloudflare configuration inspection, migrations, deploys, merge or push were performed during local release preparation.

## Prerequisites and hold points

- Review the final local release commit and release evidence. Obtain the Malad and Call First CSVs and complete isolated acceptance before deciding release readiness. Confirm the lead-sheet conversions listed in `docs/RELEASE_CANDIDATE_REPORT.md`. Confirm the desired deployed revision, existing Worker version, Cloudflare account/domain and routing, production Hyperdrive identifier, MySQL TLS, R2 bucket privacy and Durable Object namespace. Do not share secrets with this development session.
- Use Node >=22.12, pinned pnpm 12.23.0, a clean checkout at the exact approved SHA and separate controlled migration and runtime credentials. Verify current production schema/migration history and account state, including any legacy forced-change flags. Do not reset accounts without explicit authorization.
- Prepare a private production Wrangler configuration outside the tracked repository. Start from `wrangler.jsonc`, preserve compatibility flags/date, main, assets, binding names, Durable Object migration tag and cron trigger. Replace the placeholder Hyperdrive ID and local R2 name with the verified production values; configure the exact owner-approved domain route/custom domain. Retain private bucket and least-privilege runtime SQL grants. Optional providers remain disabled until consent, budget, scopes and verification are approved.
- Provision `AUTH_SECRET` and `APP_BASE_URL` through the secret manager/approved Cloudflare environment; `DATABASE_URL` is supplied by Hyperdrive for request runtime. `DIRECT_DATABASE_URL` is available only to the controlled migration runner. Never use the runtime credential for migrations, never print secrets or copy them into committed files.

## Backup and migration preflight (owner only)

1. Record the existing Worker deployment/version ID and Git revision in the change record. Record MySQL server version, schema migration list, pending migrations, data volumes, storage binding and backup timestamp. Verify owner-approved backup encryption, separate backup credential, R2 object recovery and restore capacity.
2. Take a consistent encrypted backup via the approved backup tooling, e.g. the `mysqldump` option set in `docs/runbooks/backup-restore.md` streamed into the owner-managed authenticated encryption/KMS pipeline. Store ciphertext and manifest privately, verify checksum/decryption and rehearse isolated restore. Never write unencrypted dumps to a shared location. Document restore point and 24h RPO/approved retention. Do not restore over live data without separate authorization.
3. Check `prisma migrate status` on the approved production migration runner before changing anything. If divergence, a failed migration, incompatible schema or existing data inconsistency appears, pause and reconcile. The new source columns are nullable and existing rows need no backfill. `externalLeadId` uniqueness must use MySQL's actual collation; check any existing partial deployment for conflicts. Run migration against an up-to-date representative isolated clone first, inspect duration and metadata locks, choose a maintenance window with sufficient headroom for index build/ALTER TABLE and backup.

### Manual encrypted backup command template (owner only)

The owner must supply a verified, protected MySQL client option file containing only the approved backup login/TLS options, a verified age recipient, a private backup directory, and the confirmed database name. `age` is an example authenticated-encryption tool and must already be installed/approved; never disclose the decryption identity. Verify backup and restore privileges separately. Execute in a shell with pipe failure propagation. Do not use production credentials for the isolated restore target.

```bash
set -euo pipefail
umask 077
backup_path="$OWNER_PRIVATE_BACKUP_DIR/crm-$(date -u +%Y%m%dT%H%M%SZ).sql.age"
mysqldump --defaults-extra-file="$OWNER_BACKUP_CNF" --single-transaction --skip-lock-tables --quick --routines --triggers --events --hex-blob --skip-comments --no-tablespaces --set-gtid-purged=OFF "$OWNER_DB_NAME" | age -r "$OWNER_BACKUP_RECIPIENT" > "$backup_path"
shasum -a 256 "$backup_path" > "$backup_path.sha256"
shasum -a 256 -c "$backup_path.sha256"
# Restore only to a verified fresh isolated database using distinct credentials.
age -d -i "$OWNER_BACKUP_IDENTITY" "$backup_path" | mysql --defaults-extra-file="$OWNER_ISOLATED_RESTORE_CNF" "$OWNER_ISOLATED_RESTORE_DB"
```

Record manifest, restore counts, FK checks and migration state; protect private files and keys using the approved retention policy. Never restore into the live database as a routine rollback.

## Exact owner execution sequence

Commands assume owner-controlled shell has securely injected appropriate environment values and the verified private configuration path. Placeholders are deliberately not executable values.

```bash
# In the owner-managed checkout at the approved release commit
git rev-parse HEAD
pnpm install --frozen-lockfile
pnpm prisma:validate
pnpm typecheck
pnpm lint
pnpm build
pnpm cf:build
# In the controlled migration runner with approved DIRECT_DATABASE_URL
pnpm exec prisma migrate status
# Only after reviewed backup, maintenance window and explicit migration approval
pnpm exec prisma migrate deploy
pnpm exec prisma migrate status
pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
# Only after schema is current and the verified owner-managed config is ready
pnpm exec wrangler deployments list --config "$OWNER_WRANGLER_CONFIG"
pnpm exec wrangler deploy --config "$OWNER_WRANGLER_CONFIG"
pnpm exec wrangler deployments list --config "$OWNER_WRANGLER_CONFIG"
```

`OWNER_WRANGLER_CONFIG` must be set by the owner to a verified private config whose relative paths resolve to the built project. Verify current Wrangler CLI behavior against the installed version before use; commands are never executed against production by local remediation. Production account login/activation and external provider settings are separate owner-managed decisions; avoid real test imports and unnecessary external sends.

## Post-deployment smoke checklist

- Verify health endpoint, approved domain routing, revision and Worker build version; confirm required workspace paths redirect unauthenticated users to sign-in rather than 404.
- Authorized owner signs in with their existing identity. Review Home, Clients, General notes, Follow-ups, Calendar, Pipeline, Tasks, Call notes, Proposals, Projects, Reports, Trash and Settings. Read-only checks first; do not insert synthetic or real test clients in production during smoke.
- Verify four approved accounts, active-admin authorization, no unknown registrations, secure cookies/headers, session revoke and member-management settings using owner-controlled procedures. Review flagged legacy accounts without password resets unless explicitly authorized.
- Verify actual DB migration status, representative existing client/notes/follow-up visibility, private R2 read authorization, cron health, job diagnostics and DO realtime with approved users; observe logs without raw records or secrets. Verify TLS, Hyperdrive connection and runtime grants. Optional provider consent/disconnect and sanitized failure handling only when owner authorizes live provider tests.
- Compare expected route set, dashboard and known records; record results and change window. Stop if discrepancies or data integrity issues appear.

## Importing the lead sheets (owner only, after smoke passes)

Take a backup first. In Clients → Import, upload one file, choose the follow-up date for rows without one, review the preview and each conversion note, then commit. Without an owner column, leads go to the default owner, who must be an active admin. Compare the imported count with the file's row count before starting the next file, and leave possible duplicates skipped unless you have checked them.

## Rollback (owner only)

If smoke fails, halt new writes when appropriate, preserve redacted logs, record the failing deployment and inspect migration state. Roll back Worker to the previous approved version recorded above:

```bash
pnpm exec wrangler deployments list --config "$OWNER_WRANGLER_CONFIG"
pnpm exec wrangler rollback "$PREVIOUS_APPROVED_VERSION_ID" --config "$OWNER_WRANGLER_CONFIG"
pnpm exec wrangler deployments list --config "$OWNER_WRANGLER_CONFIG"
```

Confirm exact version syntax with installed Wrangler help and verify previous application compatibility with additive schema. Migrations 09–12 add nullable columns, tables and indexes; old application can ignore them. Migration 08 adds an account flag. Leave additive structures in place; do not drop data or run reverse SQL automatically. For a partial DDL failure, review `prisma migrate status`, DB metadata and migration history before a controlled corrective migration or Prisma resolve. If data loss/corruption is suspected, isolate the verified encrypted backup restore, validate counts/FKs/schema and obtain separate explicit approval before any production restore or write resumption. Record owner sign-off and post-rollback smoke.
