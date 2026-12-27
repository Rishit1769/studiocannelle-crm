import { execFileSync } from "node:child_process";
import { config as loadEnv } from "dotenv";
import { assertSafeTestDatabaseUrl } from "../../../scripts/test-db/guard";

loadEnv({ path: ".env.test.local", quiet: true });
loadEnv({ path: ".env.test", quiet: true });

export function getTestDatabaseUrl(): string {
  return assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
}

export function runTestMigrations(databaseUrl: string): void {
  // Re-assert immediately before touching the database.
  assertSafeTestDatabaseUrl(databaseUrl);
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      DIRECT_DATABASE_URL: databaseUrl,
    },
    stdio: "pipe",
    encoding: "utf8",
  });
}
