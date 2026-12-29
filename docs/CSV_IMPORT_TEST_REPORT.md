# CSV import test report

## Real files

| Fixture | Status | Rows |
|---|---|---|
| Studio_Cannelle_Master_Leads-Malad.csv | BLOCKED — not found | Unknown |
| Studio_Cannelle_Master_Leads-Other Mumbai.csv | BLOCKED — not found | Unknown |
| Studio_Cannelle_Master_Leads-Call First.csv | BLOCKED — not found | Unknown |

Commands: `rg --files --hidden -g '*.csv' -g '!node_modules' -g '!.git'`, `find .. -iname 'Studio_Cannelle_Master_Leads*.csv' -print`. No original fixtures were located. The private fixture locations and matching filenames are ignored in Git.

## Synthetic evidence

`tests/fixtures/synthetic-leads.csv` contains invented data with the reported 20 headers. The integration suite appends a synthetic active owner and random external ID at runtime. One row passed preview and persisted. Its ID, notes (including newline), location detail and contact information were verified from client detail. Repreview rejected duplicate external ID. A malformed-width row produced `CSV_COLUMN_COUNT`. Existing integration coverage confirms valid/invalid rows, explicit duplicate override, transactional commit, checksum and same-batch idempotent retry. Unit cases validate BOM, quotes, commas, escaped quotes, newlines, blank input, file/row bounds, invalid quoting, normalized header aliases, manual mapping, duplicate headers, formula neutralization and date normalization. Final suite: 122/122 unit, 123/123 real MySQL integration, 30/30 Chromium. Concurrent commits with the same test external ID produced one persisted client. An invalid phone and date generated row-specific errors. Browser exercised unknown brand mapping, manual correction, stale-confirmation prevention, repeated import with duplicate skip and an offline/retry submission. One first import row persisted and subsequent repeat produced 0 imports, 1 duplicate skipped.

## Mapping semantics

Business name → brandName; Lead ID → externalLeadId; District → city; Category → industry; Found in → source; Phone and Email (sales-safe) → contact phone/email; Status → stage; Next follow-up → nextActionAt; What to pitch → nextAction; Priority/Website map directly. Unmapped columns are retained as visible imported details, including Area group, Type, Number check, How to reach, Budget signal, Original score, Full address and My notes. The user can alter auto mappings. A contact without named person uses the brand as contact label. Open-lead required next action/date and active owner rules remain enforced. Unknown stage/priority values are row errors instead of guessed business meaning. Indian date-only values use local midnight Asia/Kolkata; date formats not recognized are validated by the existing ISO schema. Actual source values unavailable, so mappings may need adjustment after private fixture inspection.

Import safety: 512 KiB/500 data rows unchanged, server validation, database unique external ID, transaction locking and replay of completed batches. New batches default to skipping warning rows in the UI; deliberate override remains available. Same names are warnings, no automatic merges. Imports with unique ID collisions reject those rows. No original contact data in test logs or screenshots. Remaining verification: original three files including cross-file duplicates and reimport and their large-fixture throughput. Synthetic repeated/concurrent import and browser offline retry passed. Actual local MySQL interruption during confirmation returned HTTP 500 without partial writes; after restart, retry of the same PENDING batch returned HTTP 200 and persisted exactly one client.
