# studiocannelle-crm

Studio CRM for a four-person studio. Specification: `dream_build.md`.

Needs Node 24, pnpm 12.23.0 and MySQL 8. Copy `.env.example` to `.env`.

```
pnpm install
pnpm db:migrate
pnpm auth:bootstrap
pnpm dev
```

Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm cf:build`.

Docs: `docs/runbooks/` (auth, storage, Trash, backup, integrations),
`docs/phases/` (evidence), `docs/decisions/`.

## Demo data

With a local database migrated and one administrator activated,
`DIRECT_DATABASE_URL=... pnpm db:seed` adds a few fake leads, a task and a
meeting. It refuses non-local databases. Architecture notes are in
`docs/architecture/overview.md`.
