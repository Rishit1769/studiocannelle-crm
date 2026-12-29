# Local migration safety review

Scope: isolated loopback MySQL only. No production schema, row, migration history or infrastructure accessed. Owner must review real table sizes, collation, migration history and locks before applying changes manually.

| Migration | SQL effect | Compatibility and locking | Local upgrade result |
|---|---|---|---|
| 20261229000009_import_lead_details | Adds nullable `externalLeadId` VARCHAR(191), nullable JSON `importedDetails`, unique index | Existing rows remain NULL; MySQL permits multiple NULLs in unique indexes. Existing application can omit both fields. Index build scans Client and may require metadata locks; collation affects non-NULL ID equality. No assumption about online DDL on owner database. | PASS existing legacy rows and next actions preserved; duplicate external ID rejected, separate NULL rows accepted; JSON persisted |
| 20261229000010_general_notes | Creates GeneralNote with nullable client/author, timestamps, version and indexes | Additive separate table; foreign key creation may take metadata locks on Client/User. Client delete cascades; author delete sets NULL. Existing app can ignore table. | PASS legacy rows preserved; valid linked note inserted; invalid FK rejected |
| 20261229000011_followup_completion | Creates FollowUpCompletion with non-null client, nullable actor, timestamps, action and indexes | Additive table; client cascade and actor SET NULL preserve ownership semantics. FKs can lock referenced tables during DDL. | PASS original client fields preserved; completion created, parent cascade removed dependent note and completion, second legacy row unaffected |
| 20261229000012_general_note_trash | Adds nullable deletedAt/deletedById and deletedAt index to GeneralNote | Adds fields only; existing notes remain visible with NULL deletion state. Index build/ALTER may take metadata lock; intentional historical actor identifier matches work Trash style. Requires migration 10 before execution. | PASS deletedAt and actor set and cleared; legacy Client rows retained |

## Actual rehearsal

`MYSQL_ADMIN_PORT=<port> scripts/test-db/upgrade-rehearsal.sh <new_name>_test` applies migrations 01–08, inserts one synthetic admin and two legacy clients, applies 09–12 one at a time, and checks the legacy rows, NULL and duplicate external IDs, note foreign keys, soft delete/restore columns and client cascade. It passed on MySQL 26.7.0. The integration suite separately runs `prisma migrate deploy`; status reports 12 applied and the schema diff is empty.

## Owner-managed deployment safeguards

Backup before migration; verify encrypted manifest and isolated restore, migration history, actual collation, table volumes, DDL locks, runtime grants, application version and available maintenance window. Use an approved controlled migration runner; don't use a runtime login. Additive migration order 09, 10, 11, 12 follows the existing 01–08. MariaDB adapter/MySQL connectivity validated locally; exact production MySQL version, transport and metadata-lock duration are DEFERRED_TO_OWNER. On failure do not drop columns or tables. Revert Worker to previous recorded version, retain additive structures, inspect Prisma migration status and reconcile partial DDL before any controlled corrective migration/resolve. Restoration of production data requires separate owner approval. See `docs/runbooks/owner-production-release.md`.
