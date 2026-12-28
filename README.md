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
