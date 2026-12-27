# Phase 1 acceptance report

Date: 2026-12-27. Implementation revision: `7bcd5f4a7c202aa2d26832797d8e5f566538a8b0` (local main). Approved specification SHA-256: `2886963bc83a304aa20d58817c3e994ea129dd1b2929b07555af45083e1cec51`.

## Local acceptance evidence

| Approved Phase 1 acceptance | Independent result |
|---|---|
| Four exact identities, shared permissions and denial | PASS. A fresh guarded local test database bootstrapped the pinned four identities twice, activated with unique synthetic credentials, signed in, and each edited the same synthetic lead through authenticated routes. Unknown, inactive and expired sessions denied. No real credentials or email delivery used. |
| Mobile lead and call timing | PASS. Browser mobile lead journey completed in 2.8 seconds and the entire two-user call-note/draft/unread journey in 14.4 seconds, within the 60/120-second targets. |
| New committed note and personal unread | PASS. Two authenticated browser sessions show the committed note without a manual reload, with individual read/unread. Real local workerd additionally verified authenticated DO WebSocket invalidation, unauthorized upgrade denial, revocation/expiry/inactive closure and reconnect recovery. |
| Core invariants/CSV/audit/Trash | PASS. Isolated MySQL tests cover concurrency-safe sequential codes, open-stage and Lost/Nurture validation, normalized duplicate warnings, DNC, late calls, primary contact, draft isolation, CSV mapping/preview/confirmed idempotent import and formula-safe export, saved-view CAS, redacted audit and Trash deletion/restore/purge. Browser uses actual CSV API, contacts, details, list and responsive views. |
| Private attachments | PASS locally. Real workerd R2 emulation exercised mixed-case multipart boundary, byte-identical download, anonymous and parent-hidden denial, restore and confirmed purge. |
| Keyboard UX | PASS. Tab-only sign-in, skip link, navigation, keyboard global search and Quick add. |
| Remote deployment smoke and isolated staging restore | PENDING. Local workerd and encrypted restore drills passed. Actual deployed Worker, remote TLS Hyperdrive/MySQL, staging private R2/DO bindings and restore remain to be verified with owner-authorized infrastructure. |

## Checks

- `pnpm prisma:validate`, `pnpm lint` (zero errors, seven warnings), `pnpm typecheck`, `pnpm test:unit` (117), `pnpm test:integration` (85), `pnpm test:e2e` (20), and `pnpm cf:build` passed independently on the complete local implementation. The two added acceptance tests passed independently in targeted runs, bringing the local evidence to 86 integration and 21 Chromium tests.
- `bash scripts/smoke/verify-local-workerd.sh --skip-build` passed against an independently built Worker and guarded local MySQL. Full build passed separately. Smoke cleans exact synthetic fixtures, isolated temporary Worker state, and generated credentials.
- `pnpm exec tsx scripts/backup/local-drill.ts` passed independently: five migrations, 22 tables, 29 rows, 33 foreign keys with zero orphans, AES-256-GCM encryption and tamper/wrong-key rejection, synthetic auth fixture, representative transaction/rollback, and cleanup of exact isolated schemas. See `docs/runbooks/backup-restore.md`.
- Prisma migrations 1–5 are retained. See `docs/runbooks/staging-smoke.md` and `docs/phases/phase-1-local-compatibility.md` for local and staging topology and rollback procedure.

## Outstanding authorization and scope

Phase 1 local implementation is complete. Phase 1 closure remains pending the deployed staging smoke and isolated remote restore required by §§4.2 and 10, including staging Cloudflare authorization, isolated remote MySQL TLS/Hyperdrive connectivity, distinct runtime/migration/backup credentials, and separate staging private R2 and Durable Object bindings. The owner previously authorized local Phase 1 work while deferring deployment evidence. No actual staging/prod deployment or real-user account activation occurred. Phase 2 requires explicit owner authorization after closure or an explicit amendment to the staging gate. The calendar meeting form (prefilled from Meeting booked) and linked follow-up/task event workflows are sequenced with Phase 2 calendar, with no invented meeting times. External email integrations remain approval-gated.
