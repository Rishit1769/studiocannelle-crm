import "dotenv/config";
import path from "node:path";
import { defineConfig } from "prisma/config";

// Prisma Migrate always runs from a controlled Node runner using a dedicated
// least-privilege migration connection (DIRECT_DATABASE_URL). The Worker
// runtime never uses this config; it connects through the Hyperdrive binding
// via src/server/db/runtime.ts. There is deliberately no runtime
// DATABASE_URL fallback. The sentinel target is a non-existent local database
// so schema-only commands (validate/generate) work without configuration while
// any migrate command still fails safely instead of touching another database.
const migrationUrl =
  process.env.DIRECT_DATABASE_URL?.trim() ||
  "mysql://unconfigured:unconfigured@127.0.0.1:3306/studiocanelle_migration_unconfigured";

export default defineConfig({
  schema: path.join("prisma", "schema.prisma"),
  migrations: {
    path: path.join("prisma", "migrations"),
  },
  datasource: {
    url: migrationUrl,
  },
});
