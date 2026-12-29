# Security audit

Scope: repository and isolated synthetic database; no production credentials inspected or printed. The forced-change path for previously flagged accounts was retained; the conflicting shared-password provisioning path was replaced with pending invitations. Secrets in .env were not printed or modified. Test data restricted to loopback `_test` guard and a disposable MySQL instance; real fixture paths ignored.

| Finding | Severity / state | Evidence/action |
|---|---|---|
| Existing default password provisioning | High / REMEDIATED LOCALLY | Restored pending credential-free bootstrap and member creation with single-use invitation links. Forced-password-change support remains for already flagged accounts, covered by unique synthetic temporary credentials. Fresh isolated account integration passed. Any existing production accounts flagged before the repair require owner-authorized review; no production resets performed. |
| Protected endpoints | Verified locally | Active admin guard and origin checks in `permissions`, `auth/http`, `api/router`; new routes use common protected dispatcher. File/auth/permission integration, protected-route Chromium sweep and local Worker authentication/revocation passed. |
| CSV privacy and injection | Mitigated | Size/row bounds, schema validation, parameterized Prisma access, formula-neutralizing export, source details rendered as text, checksum and unique external ID. No raw source data retained in audit metadata. |
| Note and completion writes | Mitigated | CAS and transactions, actor from authenticated session, parent visibility, additive FKs, note Trash restore/purge path. |
| Dependencies | REMEDIATED | Initial full audit: effect 3.20.0 high (GHSA-7589-6fvf-x4pw), mysql2 3.24.4 high (GHSA-f763-mv98-7rv9), terser 5.46.0 moderate (GHSA-6jpm-p5cq-9q44). Patched overrides effect 3.22.1, mysql2 3.25.0, terser 5.51.3; `pnpm install --no-frozen-lockfile` succeeded; `pnpm audit --json` reports 0 vulnerabilities at all severity levels. |
| Database and Cloudflare | OPEN | Hyperdrive ID in tracked config is placeholder; private R2 local bucket configured. Production TLS, secure headers, runtime grants, actual migrations and remote Worker cannot be established from local test. MySQL local test server was initialized fresh on loopback; root test login is disposable only. |
| Retention and observability | PARTIAL | Existing audit and failed-job screens, soft-delete retention, parent cascade for new notes/completions. New note Trash integrated; data rights and live retention execution unverified. |

Dependency scan reported zero advisories after updates. Production configuration and any pre-existing flagged accounts remain unverified. No live external integration was activated.

## Verification updates

Full browser route sweep checked anonymous requests against every discovered non-public API and passed. Chromium mobile/desktop/dark-mode axe and console sweep passed. Local workerd verified Secure/HttpOnly cookie flags, revocation, session expiry, active-admin recheck, cross-origin WebSocket refusal, private R2 upload/download/parent visibility/purge and authenticated invalidations. Production unauthenticated Health 200; reported core routes 307; missing module routes 404. No authenticated production requests or modifications. Migration status and diff matched all 12 migrations; encrypted restore checked all 49 table counts and 72 zero-orphan foreign keys with 42 synthetic rows.

The real local MySQL interruption initially revealed a false HTTP 401 caused by swallowing session-store errors. The final auth correction propagates infrastructure failures to the protected route error handler, continues to deny access during the outage and returns a redacted 500; after restart the existing valid session can retry safely. Final probe confirmed zero partial clients and exactly one committed row on retry. Integration 123/123 and final built Worker auth/R2/realtime smoke passed.
