import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { assertSafeTestDatabaseUrl } from "./scripts/test-db/guard";
import { getTestDatabaseUrl } from "./tests/integration/helpers/test-db";

// Guarded isolated test database only: refuses anything that is not a
// loopback `_test` database. No real credentials or environment files are used.
const testDatabaseUrl = getTestDatabaseUrl();
// Generated per run, test-only; never logged or committed.
const testAuthSecret = randomBytes(32).toString("hex");
// E2E_BASE_URL points the suite at a server that is already running (for example
// the built Worker under `wrangler dev`). E2E_RUNTIME_DATABASE_URL runs the app
// with a narrower database login than the one used for fixtures and migrations.
const externalURL = process.env.E2E_BASE_URL;
if (externalURL) {
  const url = new URL(externalURL);
  if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password) {
    throw new Error("E2E_BASE_URL must target a loopback test application.");
  }
}
const baseURL = externalURL ?? "http://127.0.0.1:3100";
const runtimeDatabaseUrl = assertSafeTestDatabaseUrl(process.env.E2E_RUNTIME_DATABASE_URL ?? testDatabaseUrl);

const inheritedEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  ),
);

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: externalURL ? undefined : {
    command: "pnpm build && pnpm exec next start -H 127.0.0.1 -p 3100",
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      ...inheritedEnv,
      DATABASE_URL: runtimeDatabaseUrl,
      DIRECT_DATABASE_URL: testDatabaseUrl,
      CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: runtimeDatabaseUrl,
      AUTH_SECRET: testAuthSecret,
      APP_BASE_URL: baseURL,
      SELF_HOSTED: "true",
      NODE_ENV: "production",
    },
  },
});
