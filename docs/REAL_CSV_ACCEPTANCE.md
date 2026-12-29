# Real CSV acceptance — partial (1 of 3 files)

Only aggregate counts are recorded here. The file was copied into the gitignored `test-data/` directory and imported into disposable loopback databases. No production database was used.

## Studio_Cannelle_Master_Leads-Other Mumbai.csv

SHA-256 `0bffea8fb69931a303917ddfbcdb4072bb4af0e60b16e4dc0578bf690045ed70`

| Step | Result |
|---|---|
| Source data rows | 121 |
| Before the importer fix | 0 valid, 121 rejected (priority, status; some website, email, phone values) |
| After the fix, no follow-up date chosen | 121 rejected: follow-up date required |
| After the fix, date chosen | 121 valid, 0 errors, 0 duplicate warnings |
| Imported | 121 clients, 53 contacts |
| Priority | 7 Hot, 36 Warm, 78 Cold (source: 7 A, 36 B, 73 + 5 C) |
| Repeat preview | 0 valid (lead IDs already present) |
| Retry of the same batch | No additional clients |
| Import screen (Chromium) | 121 of 121 imported; commit 3.7 s on this machine |

Columns without a CRM field are kept on each client as imported details, as is the original text of every converted value.

## Still blocked

`Studio_Cannelle_Master_Leads-Malad.csv` and `Studio_Cannelle_Master_Leads-Call First.csv` were not found. Cross-file duplicates and any formats specific to those files are unverified. Place them in `test-data/` to run acceptance.
