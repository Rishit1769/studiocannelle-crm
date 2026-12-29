# Backup and restore runbook

Status: Approved backup/retention objectives exist from Phase 0; the **local encrypted backup/restore drill is implemented and passed locally** using loopback MySQL and synthetic data only. No production or staging backup, restore, deployment or provider action has been performed. **Remote staging restore remains blocked** by missing explicit authorization, connectivity, isolated staging MySQL and separate backup/restore credentials; do not represent the local drill as staging evidence.

References: approved specification §9 (backup/restore, retention), §10 Phase 1 acceptance (isolated staging database and restore procedure), §11 Data and CI, approved Phase 0 proposal (`docs/phases/phase-0-proposal.md` migration/backup paragraph) and `PROGRESS.md` owner approval of Phase 0 (including backup/retention objectives). `dream_build.md` is preserved unchanged.

## Approved backup and recovery objectives

Conservative reading of the approved Phase 0 proposal and owner approval:

- **Workflow**: daily **encrypted consistent MySQL snapshot/dump** using a **separate backup credential**, restricted access and restricted offsite retention.
- **Retention**: **30 days** of daily encrypted backups (proposed in Phase 0 and approved with the backup/retention objectives). Expiry/deletion automation is not implemented in this repository yet; an operator must enforce retention in the chosen backup store.
- **RPO**: **24 hours** (at most one day of committed data may be lost; daily backup cadence).
- **RTO**: **4 hours** (target time to restore and verify service after approval to restore).
- **Restore policy**: restore only to an **isolated fresh/empty instance or database** and verify migrations, counts, FK integrity, authentication and a representative transaction. **Never restore over an existing populated database**; never restore over live staging or production without explicit owner authorization and a separate approved change. At least one successful verified restore is required before launch.

These numbers are the approved planning objectives, not measured production SLAs. Local drill runtime/throughput is not evidence that RTO 4h holds at production data volume.

## Separate credentials and environment isolation

Use distinct least-privilege MySQL accounts and secrets per environment; never reuse credentials across development, test, staging and production, and never commit or log them:

- **Runtime account**: DML only (application operations).
- **Migration account**: DDL for `prisma migrate deploy` via `DIRECT_DATABASE_URL` only.
- **Backup account** (production/staging, not yet provisioned): read-only permissions sufficient for `mysqldump --single-transaction` (`SELECT`, `SHOW VIEW`, `TRIGGER`, `EVENT` as applicable), no DML/DDL. Its URL/secret lives only in the operator's secret store or scheduler secret configuration.
- **Restore account** (production/staging, not yet provisioned): privileges only on the isolated restore target, not the live database.

Remote connections must use TLS with certificate validation. Keep backup encryption keys separate from the ciphertext and manifest (managed secret store/KMS with documented access and rotation). Local drill uses an ephemeral per-run key held only in process memory and loopback MySQL credentials from `.env.test.local`/`.env.test`; no real credentials or data are used.

## Controlled backup workflow (approved target workflow; production infrastructure deferred)

1. Confirm the approved environment/account and that the target database matches the intended source; never run from test scripts against staging/production.
2. Take a consistent InnoDB logical dump using `mysqldump` with `--single-transaction --skip-lock-tables --quick --routines --triggers --events --hex-blob --skip-comments --no-tablespaces --set-gtid-purged=OFF` and the backup account. Do not write an unencrypted dump to persistent or shared storage.
3. Encrypt the dump in the same controlled pipeline with authenticated encryption. The local drill uses **AES-256-GCM** with a random 96-bit IV, fixed application AAD (`studiocanelle-backup-drill-v1`), a 256-bit key, and verifies the auth tag before use. Production should use the approved managed key/KMS workflow; if `age`/GPG is approved instead, it must provide authenticated encryption or a detached checksum that is verified before restore. Store only ciphertext plus a manifest (format version, timestamp, algorithm, plaintext SHA-256, ciphertext SHA-256, byte sizes, table/migration/FK counts). Never store the key beside the ciphertext.
4. Write temporary files only in a private directory (`0700`) with file mode `0600`, and remove them after transfer/restore. Avoid plaintext temp files where streaming is possible.
5. Upload ciphertext and manifest to the approved restricted offsite backup store with least-privilege access; keep 30 daily backups per approved retention. Record redacted metadata: timestamp, schema/migration version, checksums, size, operator/scheduler job id and success/failure. Never log credentials, URLs, keys or row contents.
6. Alert on failed/missing daily backup and on checksum/decrypt verification failure. No scheduler or alerting implementation exists in this repository yet.

## Restore procedure (controlled; never over a populated database)

1. Obtain operator authorization and confirm the target is an **isolated fresh/empty** MySQL database/instance with separate restore credentials and TLS validation for remote hosts. Refuse restore if the target contains any tables or already exists as a populated database.
2. Verify the encrypted artifact's ciphertext SHA-256 against the manifest and decrypt it, requiring authenticated decryption success (tamper or wrong key must fail). Verify the decrypted plaintext SHA-256 against the manifest.
3. Restore the plaintext dump over a private pipe or private temporary file directly into the empty target only. Never drop, overwrite or truncate an existing database as part of restore.
4. Verify the restored target exactly:
   - migration state (`_prisma_migrations` rows, checksums and applied/finished state) and controlled `prisma migrate status` reports up to date;
   - identical table list and exact row counts for every table;
   - identical FK metadata and zero orphan rows for every foreign key;
   - authentication data: active synthetic/approved account state and password hash verifies using the application's PBKDF2 implementation, wrong password fails, inactive/unknown accounts remain denied at the data layer, and stored sessions are as expected (HTTP sign-in smoke is separate);
   - a representative multi-record committed transaction, a forced rollback leaving no rows, and rejection of an invalid FK write.
5. Record redacted evidence (timestamp, commit, migration version, checksums, counts, results, operator) and clean up the exact isolated target/restore credentials per approved procedure. If any check fails, stop and document the failure; do not repoint the live application at the restore target.
6. For a real recovery, only after owner approval and successful verification, follow the approved deployment/rollback procedure to point the application at the verified database and re-enable service; recreate/restore attachment objects separately if applicable.

## Local encrypted backup/restore drill (implemented and verified)

Command (from repo root, with `TEST_DATABASE_URL` configured in `.env.test.local`/`.env.test` to a loopback `*_test` database; it is used only as a credential/host template):

```bash
pnpm exec tsx scripts/backup/local-drill.ts
```

`scripts/backup/local-drill.ts` is the reproducible guarded local drill. It:

- Requires `TEST_DATABASE_URL` to pass `scripts/test-db/guard.ts` (loopback MySQL/MariaDB, database name `^[A-Za-z0-9_]+_test$`, no prod-looking host/name, no query/fragment options). It refuses to use the named database itself as source/target.
- Derives two fresh unique guarded names per run (`studiocanelle_bk_<8-hex>_src_test` and `studiocanelle_bk_<8-hex>_dst_test`), refuses if either already exists, creates them itself, and in cleanup drops only those exact run-generated names after re-validating the guard and loopback host. It does not touch `studiocanelle_test` or any other existing database.
- Applies the reviewed Prisma migrations to the fresh source through the controlled Node runner (`DIRECT_DATABASE_URL` scoped to source) and seeds a synthetic fixture covering all Phase 1 tables (22 tables including `_prisma_migrations`), synthetic active/inactive/second users with app-compatible PBKDF2 hashes, session, account, token, rate-limit row, settings, service, client codes/sequence, active and soft-deleted clients, contact, call note, read marker, comment/mention, stage history, saved view, activity, import batch, draft and attachment metadata. All people/emails/phones are synthetic `example.test` data.
- Takes a consistent `mysqldump --single-transaction` dump and encrypts it in memory with AES-256-GCM using a per-run random key never written to disk; the plaintext dump is never written to disk. Ciphertext and manifest are written to a private `0700` temp directory with `0600` files and removed after the drill.
- Verifies the on-disk ciphertext checksum, rejects a tampered ciphertext and a wrong key, verifies authenticated decryption and the plaintext checksum, then restores only into the still-empty target (asserts zero tables before restore).
- Verifies restored migration rows/checksums and `prisma migrate status`, exact table list and row counts, exact FK metadata and zero orphans for all 33 FKs, synthetic auth data checks, a committed representative multi-record transaction, a forced rollback and FK rejection, then drops only its exact synthetic databases and removes temp files. Errors are sanitized so database URLs/passwords are not printed.

Daily scheduled backup: `scripts/backup/daily-backup.mjs` is scheduled at 03:15 UTC (`crontab -l`). It takes a fresh encrypted MySQL dump and private-storage archive (including `call-audio/*.mp3`), restores both into isolated targets (temporary database and temporary directory) and verifies counts/FKs/migrations/file hashes, then uploads the encrypted artifacts and manifests to the private GitHub repository `Rishit1769/studiocannelle-crm-backups` and verifies their remote SHA-256. Last run summary: `~/studiocannelle-crm-deploy/logs/backup-last.json`.

Storage/call-recording drill: `pnpm exec tsx scripts/backup/storage-backup.ts drill` creates synthetic `call-audio/<recording>.mp3` plus an attachment, encrypts a tar.gz archive with AES-256-GCM, restores it into a fresh temporary directory, checks every file hash and the call-recording count, and rejects tampered ciphertext and a wrong key. For the configured server storage use `pnpm exec tsx scripts/backup/storage-backup.ts backup` (reads `LOCAL_ATTACHMENT_STORAGE_DIR`, `BACKUP_KEY_FILE`, `BACKUP_OUTPUT_DIR`). A synthetic drill passing is local evidence only; production attachment/call-audio objects still require the approved storage store and key escrow.

Last local drill result on this host (2026-12-27, loopback local MySQL, `run b5afcdae`; an earlier run `ae8b7c11` also passed): **PASS** all steps — fresh source/target created; 5 migrations applied; synthetic fixture seeded; source baseline 22 tables, 5 migrations, 33 FKs; authenticated AES-256-GCM artifact verified (tamper and wrong-key rejected); restore into fresh target; restored migrations and status match; all 22 table counts match (29 rows); 33 FKs zero orphans; synthetic auth fixture verified; representative transaction/rollback/FK checks passed; exact synthetic databases and private temp files cleaned up; no leftover drill databases or temp directories. This is local synthetic evidence only.

## Limitations and pending work

- **Remote staging restore remains blocked**: no explicit staging restore authorization, Cloudflare/staging connectivity, isolated remote staging MySQL/TLS or separate staging backup/restore credentials are available. The local drill is not staging proof and must not be reported as such.
- **No production backup exists**: scheduler, offsite restricted backup store, KMS/secret-managed encryption key storage, key rotation/escrow, retention expiry automation, monitoring/alerts and restore drills at production data volume are not implemented or provisioned.
- **Key handling**: the local drill uses an ephemeral in-memory key, which proves authenticated encryption and restore but is not a production key-management workflow; production requires separately stored/access-controlled keys and documented recovery of keys.
- **Backup scope**: the logical MySQL dump covers database tables. Private attachment objects and call recordings under `LOCAL_ATTACHMENT_STORAGE_DIR` (including `call-audio/*.mp3`) are covered by a separate encrypted storage archive produced with `pnpm exec tsx scripts/backup/storage-backup.ts backup`; its manifest records file count, call-recording count and checksums, and the command decrypts and restores the archive into an isolated temporary directory before reporting success. Use the same key separation rules as the database artifact and verify both artifacts before a real restore. Provider configuration/users/grants and binary logs/PITR remain separate operational concerns.
- **Local-only constraints**: drill requires loopback MySQL, local `mysql`/`mysqldump`, and test credentials; it refuses non-`_test` names and non-loopback hosts by design. It drops only the exact synthetic databases it created.
- **Auth verification depth**: the drill verifies restored auth data using the app's password hashing and stored session/state rows; it does not start the Worker/HTTP sign-in flow (covered separately by `scripts/smoke/local-workerd.ts`).
- **No production/staging/commit/push/deploy actions** were performed by this drill.
