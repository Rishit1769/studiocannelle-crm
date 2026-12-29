# Production preflight — DEFERRED_TO_OWNER

Owner explicitly prohibits production access. This continuation made no production requests, database connections, configuration reads, account changes, migrations, deployment, merge or push. No production credentials requested.

| Check | Status | Owner evidence |
|---|---|---|
| Deployed revision | DEFERRED_TO_OWNER | Exact current SHA and Worker version ID |
| Domain and missing routes | DEFERRED_TO_OWNER | Historical prior task HTTP 404 for eight module routes, local baseline exposes all; current cause/revision unknown. Compare approved release route set to deployed Worker and domain routing, without guessing. |
| Cloudflare configuration | DEFERRED_TO_OWNER | Verified Worker, compatibility, domain, assets, cron, DO bindings, private R2 and actual Hyperdrive ID |
| Environment config | DEFERRED_TO_OWNER | Verify required keys exist, values private; optional providers disabled until approved |
| MySQL connectivity/auth/TLS/migrations | DEFERRED_TO_OWNER | Owner-controlled migration status/schema diff/rehearsal, tested TLS/runtime grants and member/session policy |
| External dependencies | DEFERRED_TO_OWNER | Provider consent, scopes, approved costs, token revoke and live smoke |
| Deployment and recovery | DEFERRED_TO_OWNER | Verified backup/restore, previous deploy version, explicit owner change approval |

See `docs/runbooks/owner-production-release.md` for exact manual owner sequence.
