import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { getTestDatabaseUrl } from "./tests/integration/helpers/test-db";

// Guarded isolated test database only: refuses anything that is not a
// loopback `_test` database. No real credentials or environment files are used.
const testDatabaseUrl = getTestDatabaseUrl();
// Generated per run, test-only; never logged or committed.
const testAuthSecret = randomBytes(32).toString("hex");
const baseURL = "http://127.0.0.1:3100";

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
  webServer: {
    command: "pnpm build && pnpm exec next start -H 127.0.0.1 -p 3100",
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      ...inheritedEnv,
      DATABASE_URL: testDatabaseUrl,
      AUTH_SECRET: testAuthSecret,
      APP_BASE_URL: baseURL,
      NODE_ENV: "production",
    },
  },
});
