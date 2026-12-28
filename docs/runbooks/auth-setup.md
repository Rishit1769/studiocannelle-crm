# Authentication setup and administration runbook (Phase 1)

Invite-only authentication for the four approved equal-admin identities.
No public registration, no anonymous access, no email dispatch and no
pre-set or shared passwords.

## Environment keys

Copy `.env.example` to `.env` and set local-only values:

- `AUTH_SECRET` — Auth.js v5 JWT encryption secret, at least 32 characters.
  Generate a unique random value per environment; never commit or log it.
- `APP_BASE_URL` — public application origin used to build offline links
  (defaults to `http://localhost:3000` when unset).
- `DIRECT_DATABASE_URL` — direct connection used only by migrations and the
  controlled Node bootstrap/admin commands.
- `DATABASE_URL` / `HYPERDRIVE` — runtime connection (unchanged).
- `TEST_DATABASE_URL` — isolated loopback test database ending in `_test`.

In production (`NODE_ENV=production`) the session cookie is always
`__Secure-authjs.session-token` with `HttpOnly`, `Secure`, `SameSite=Lax`,
`Path=/` and an 8-hour lifetime. Local HTTP development uses the non-prefixed
`authjs.session-token` name with the same flags except `Secure`.

## Migration

Migration 3 (`20261227000003_auth_credentials`) is additive:

- `User.passwordHash` (nullable, PBKDF2-SHA256 hash only).
- `VerificationToken.purpose` (`INVITE` / `RECOVERY`, default `INVITE`) and
  supporting indexes.
- `AuthRateLimit` table for persistent hashed rate-limit buckets.

Migrations 1 and 2 are unchanged. Apply from a controlled runner only:
`DIRECT_DATABASE_URL=... pnpm db:migrate`.

## Seed/provision the four approved admins

The exact allowlist is pinned in `src/server/auth/constants.ts` and is never
inferred from the email domain. All four have identical ADMIN privileges.

```bash
DIRECT_DATABASE_URL=... pnpm auth:bootstrap --confirm-bootstrap
```

The command requires the explicit `--confirm-bootstrap` flag and is
idempotent: it creates missing identities as `PENDING` with no password and
never modifies an existing row (an ACTIVE account, password or state is never
reset). Do not run it against a real database from tests or fixtures; tests
use synthetic identities in an isolated `_test` database. Never commit or log
database URLs.

## Managing members in the app

Once one administrator is active, Settings → Workspace members can add a
member, reissue an invite, issue a recovery link, reset access, sign a member
out everywhere, deactivate and reactivate. Each action asks for the signed-in
administrator's password, is rate limited and is written to the activity log.
Links are shown once and are never emailed by the app. The last active
administrator cannot be deactivated. The command line below is still needed for
the first administrator and when nobody can sign in.

## Invitation, activation and recovery (offline, administrator-issued)

Email delivery is deliberately disabled until the owner approves a mail
provider and domain ownership. Links are issued offline by an administrator
using the controlled Node command, which requires an explicit confirmation
flag for each action. Before issuing any link, verify the member's identity
out of band (known studio member, expected email address, in-person or
approved channel). Token-bearing links are printed to stdout once for hand
delivery; they are never written to audit metadata or application logs.

```bash
# Add a pending member (deliberate confirmation)
DIRECT_DATABASE_URL=... pnpm auth:admin add \
  --email member@studio.xyz --name "Full Name" --confirm-add

# Issue a single-use 24-hour activation link
DIRECT_DATABASE_URL=... pnpm auth:admin invite \
  --email member@studio.xyz --confirm-issue-invite

# Issue a single-use 1-hour recovery link (active account only)
DIRECT_DATABASE_URL=... pnpm auth:admin recovery \
  --email member@studio.xyz --confirm-issue-recovery

# Reset an active account: revoke all sessions and issue a recovery link
DIRECT_DATABASE_URL=... pnpm auth:admin reset \
  --email member@studio.xyz --confirm-reset

# Deactivate a member (last active admin is refused; all sessions revoked)
DIRECT_DATABASE_URL=... pnpm auth:admin deactivate \
  --email member@studio.xyz --confirm-deactivate

# Revoke sessions only
DIRECT_DATABASE_URL=... pnpm auth:admin revoke-sessions \
  --email member@studio.xyz --confirm-revoke-sessions
```

Also set `APP_BASE_URL` so printed links point at the correct origin. Only
SHA-256 hashes of tokens are stored (`VerificationToken.tokenHash`); tokens
are differentiated by purpose, expire, and are consumed transactionally so
only one concurrent activation/reset can succeed. Issuing a new link
consumes older unconsumed links of the same purpose.

## Sign-in, recovery UI and endpoints

- `POST /api/auth/sign-in` — JSON `{ email, password }`; generic error for
  unknown, wrong-password, pending and inactive accounts; rate-limited per
  normalized email and client IP in MySQL (`AuthRateLimit`, hashed keys).
  Session creation, credential-version/active-state recheck and the sign-in
  audit entry run atomically under a user row lock.
- `POST /api/auth/sign-out` — revokes the stored session and clears the cookie;
  returns HTTP 500 and retains the cookie for retry if a valid session cannot
  be revoked. The UI surfaces the error and allows retry.
- `POST /api/auth/activate` — JSON `{ token, password }`; rate-limited per
  hashed token identifier (`activate-token`) and client IP (`activate-ip`)
  before password hashing.
- `POST /api/auth/recover` — JSON `{ token, password }`; rate-limited per
  hashed token identifier (`recover-token`) and client IP (`recover-ip`)
  before password hashing; revokes all existing sessions after a successful
  reset.
- `POST /api/auth/recovery-request` — generic acknowledgement only; rate
  limited; never mints or returns a link and never sends email. The response
  and `/recover` page direct the user to contact a studio administrator
  directly for an offline identity-verified link; no automatic follow-up
  workflow exists.
- Pages: `/sign-in`, `/activate?token=...`, `/recover?token=...`. `/` is a
  protected entry page requiring an active ADMIN session.

All state-changing endpoints require a same-origin `Origin` header and JSON
content type, and responses are `no-store`. No endpoint issues recovery or
invitation links unauthenticated.

## Security model

- Auth.js v5 beta.32 `next-auth/jwt` encode/decode with explicit `exp`
  enforcement (decode alone does not reject expired tokens).
- JWT carries a per-session opaque token; MySQL stores only its SHA-256 hash
  in `Session.tokenHash`. Every protected request re-verifies token expiry,
  session row expiry, revocation and ACTIVE ADMIN membership.
- Passwords: Web Crypto PBKDF2-SHA256, 600,000 iterations, 16-byte random
  salt, 32-byte key, constant-time comparison. Minimum 12 characters with at
  least three character classes.
- Rate limits are persisted in MySQL with hashed keys; unknown-account paths
  follow the same buckets and generic responses. Activation/recovery token
  redemption has separate per-token-hash and per-IP buckets checked before
  PBKDF2 hashing.
- Resetting an active account revokes sessions and clears its stored password
  hash while leaving it ACTIVE, so the old password cannot sign in until the
  recovery link sets a new one. Link issuance is serialized per account so
  only the newest link is usable.
- Last-active-admin guard locks active ADMIN rows in a transaction so
  concurrent deactivations cannot remove the final active admin.
- Audit entries record action, entity and minimal metadata only — never
  password hashes, tokens or secrets.

## Browser verification (production build, isolated test database)

`pnpm test:e2e` starts a production `next build`/`next start` server on
`127.0.0.1:3100` with `reuseExistingServer: false`. The Playwright config
requires the guarded loopback `TEST_DATABASE_URL` (loaded from `.env.test` or
the process environment), maps it to the server's `DATABASE_URL`, and
generates a per-run test-only `AUTH_SECRET` in memory. No real `.env`
credentials are loaded, the URL/secret are never logged, and the test server
never attaches to an existing server. `tests/e2e/global-setup.ts` applies
migrations to the guarded `_test` database before browser tests run.

Browser tests create synthetic pending/active/inactive members with unique
emails and clean up their exact User, Session, VerificationToken,
ActivityLog and hashed AuthRateLimit rows afterwards. They exercise real
activation, sign-in, protected workspace access, secure session cookie flags
(`__Secure-authjs.session-token`, HttpOnly, Secure, SameSite=Lax, Path=/,
~8 hour expiry), generic denial for unknown/inactive accounts and oversized
passwords, sign-out revocation with replay rejection, and token-page headers.
`/activate` and `/recover` responses send `Referrer-Policy: no-referrer` and
`Cache-Control: no-store`.

Sign-in rejects passwords longer than 128 characters with the same generic
denial before any PBKDF2 work. Sign-out acquires the database client inside
its error handling and reports failure (retaining the cookie for retry) if a
valid session cannot be verified or revoked.

## Verification commands

```bash
pnpm prisma validate
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration   # requires guarded TEST_DATABASE_URL
pnpm test:e2e
pnpm build
pnpm cf:build
```

Integration and browser tests use synthetic identities and clean up exact
records from the isolated `_test` database.
