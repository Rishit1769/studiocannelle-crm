# Architecture overview

## Runtime

```
Browser ──HTTPS──▶ Cloudflare Worker (worker.ts)
                    ├─ Next.js 16 app, built by OpenNext
                    ├─ /api/realtime ─▶ Durable Object (CallRealtimeHub)
                    ├─ scheduled() every 5 minutes: reminders, digests,
                    │    email outbox, Google Calendar sync
                    ├─ Hyperdrive ─▶ MySQL
                    └─ R2 (private files)
```

Local development uses Node with a direct MySQL connection. Prisma Migrate
only ever runs from a controlled Node runner with `DIRECT_DATABASE_URL`.

## Code layout

| Path | What lives there |
|---|---|
| `src/app` | Pages and route handlers. `(auth)` and `portal` are public, `(workspace)` needs a session. |
| `src/components` | React components. `ui/` holds the shadcn/ui primitives. |
| `src/server/services` | Business rules. Routes call these; they take the database as an argument. |
| `src/server/api` | Route table and dispatcher behind `/api/work/*`. |
| `src/server/auth`, `permissions` | Sessions, tokens, rate limits, admin checks. |
| `src/server/realtime` | WebSocket authorisation and invalidation. |
| `src/lib` | Validation schemas and code shared with the browser. |
| `prisma` | Schema, migrations and the demo seed. |

## Rules the code relies on

- Every request re-checks an active administrator session.
- Mutable records carry a `version`; a stale write is refused with 409.
- Deletes are soft. How long Trash is kept is a workspace setting (7–365 days).
- Realtime messages say only that something changed; clients re-read through the API.
- Pipeline stage keys are fixed. Their display names are a workspace setting.
- Account changes made in the app require the administrator's password.
- Outside services (Google, Resend, Anthropic) are optional and switched on by
  environment variables. AI summaries are drafts until a person accepts them.

- Client portal links grant read access to one project and carry no role
  (`docs/decisions/0002-client-portal-time-invoices.md`).

See also `docs/decisions/` and `docs/runbooks/`.
