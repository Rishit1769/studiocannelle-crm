# Phase 0 — Local compatibility evidence

Date: 2026-12-27
Status: Local workerd + isolated local MySQL compatibility spike passed; deployed Cloudflare staging smoke not yet run.

This spike was created outside the repository as throwaway infrastructure evidence. It does not add application code to the project.

## Environment

- Host: macOS arm64, Node v24.20.0, pnpm 12.23.0
- MySQL server: local Homebrew instance (version 26.7.0 reported by `SELECT VERSION()`), isolated schema `studio_compat`, dedicated `compat` user with privileges only on that schema
- Runtime: `wrangler dev` 4.177.0 (local workerd 1.20261217.1), `compatibility_date` 2026-12-20, `compatibility_flags: ["nodejs_compat"]`
- Local Hyperdrive binding with `localConnectionString`
- Dependency versions exercised: next 16.5.3, react 19.3.1, @opennextjs/cloudflare 1.21.2, prisma 7.10.1, @prisma/client 7.10.1, @prisma/adapter-mariadb 7.10.1, next-auth 5.0.0-beta.32, @auth/prisma-adapter 2.11.3, mysql2 3.15.3

## Results

### Passed

- `opennextjs-cloudflare build` produces `.open-next/worker.js` and runs under local workerd via `wrangler dev`.
- Prisma Migrate from a controlled Node runner (`prisma migrate deploy`) applies a reviewed migration to the isolated MySQL schema from `prisma.config.ts` using `DATABASE_URL`.
- Prisma Client 7.10.1 with `@prisma/adapter-mariadb` through the local Hyperdrive binding:
  - parameterized create/read/update succeed;
  - forced-error interactive transaction rolls back (row absent afterwards);
  - label containing quotes and `'; DROP TABLE SmokeItem; --` is stored literally; table remains intact;
  - sequential `SELECT ... FOR UPDATE` allocation increments correctly and returns unique 5,6,7,8.
- Auth.js v5 (`next-auth/jwt` encode/decode with `authjs.session-token` salt):
  - valid token decodes;
  - tampered token rejected;
  - wrong-secret token rejected;
  - revoked session id rejected after recording it in MySQL.
- `mysql2` 3.15.3 through Hyperdrive succeeds (`SELECT 1 + 1`, `SHOW TABLES`).

### Compatibility constraints discovered (must be applied in the app)

1. Prisma generator must set `runtime = "cloudflare"`. Without it, Prisma 7 compiles its query-compiler WASM dynamically with `new WebAssembly.Module()` and workerd throws `CompileError: WebAssembly.Module(): Wasm code generation disallowed by embedder`.
2. Prisma's `@prisma/adapter-mariadb` must be constructed with `{ useTextProtocol: true }`. Cloudflare Hyperdrive does not support MySQL prepared-statement (`COM_STMT_PREPARE`) messages. The binary protocol path failed against Hyperdrive; text protocol succeeded.
3. Hyperdrive's connection string uses the `mysql://` scheme; the `mariadb` driver requires `mariadb://`. Normalize the scheme before constructing the adapter.
4. Auth.js `decode()` throws on tampered tokens and wrong secrets (must be caught as invalid session) and does **not** enforce expiry by itself. The application must check token expiry/max age (and session revocation) on every request.
5. Concurrent `INSERT IGNORE` + `SELECT ... FOR UPDATE` allocation under InnoDB produced MySQL deadlock error 1213 for 6 of 8 parallel requests (2 committed unique values 1 and 2). Allocation/transaction code must retry deadlocks with bounded backoff.
6. During local development, stale `wrangler dev` Hyperdrive state caused authentication failures after changing the DB password; clearing local state was required. This is local tooling behavior, not a production concern.
7. With the above settings, Prisma queries execute in ~15–63 ms locally through Hyperdrive; the full build and workerd preview work on this host.

## Not yet verified (requires owner-provided production/staging infrastructure)

- Actual `wrangler deploy` to a Cloudflare staging account (no Cloudflare account/API token or wrangler login is present on this host).
- Production Hyperdrive configuration, real TLS validation, remote MySQL network access/ACL and private connectivity.
- Provider cost/quota quotes, staging account billing and domain/mail provider setup.
- R2 private retrieval, Durable Object authenticated WebSocket reconnect, Cron durable dedupe and backup/restore drill on real infrastructure.
- Node 22 LTS vs the Node 24 host used for this spike (CI should pin the chosen Node version).

## Note on repository state

This evidence was produced using a throwaway spike under the host temp directory; no spike source was added to this repository. The approved `dream_build.md` is unchanged.
