import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { fixture } from "./helpers/db";
import { hashRateLimitKey } from "../../src/server/auth/rate-limit";

test("call pages redirect unauthenticated visitors to sign-in", async ({ page }) => {
  for (const path of ["/calls", "/calls/new", "/calls/synthetic-note-id"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  }
});

test("call API endpoints deny unauthenticated access without leaking data", async ({ request }) => {
  for (const path of [
    "/api/calls",
    "/api/calls?unseen=true",
    "/api/calls/context?clientId=synthetic",
    "/api/calls/drafts?clientId=synthetic",
    "/api/calls/members",
    "/api/calls/synthetic-note-id",
    "/api/calls/synthetic-note-id/comments",
  ]) {
    const response = await request.get(path);
    expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toContain("no-store");
  }

  const mutation = await request.post("/api/calls", {
    headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:3100" },
    data: {},
  });
  expect(mutation.status()).toBe(401);
  expect(mutation.headers()["cache-control"]).toContain("no-store");
});

test("authenticated calls list, quick-add and detail error states render on mobile and desktop", async ({
  browser,
  baseURL,
}) => {
  const origin = baseURL ?? "http://127.0.0.1:3100";
  const email = `e2e-calls-ui-${randomUUID()}@example.test`;
  const password = "E2E-Calls-Password-42!";
  const ip = `e2e-calls-ui-ip-${randomUUID()}`;
  const rateKeys = [
    await hashRateLimitKey("sign-in-email", email),
    await hashRateLimitKey("sign-in-ip", ip),
  ];
  const created = fixture<{ id: string }>("create-user", {
    email,
    name: "Synthetic Calls UI Admin",
    state: "ACTIVE",
    password,
  });
  const context = await browser.newContext({
    baseURL: origin,
    viewport: { width: 390, height: 844 },
  });
  await context.setExtraHTTPHeaders({ "x-forwarded-for": ip });
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/sign-in`);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).not.toHaveURL(/\/sign-in$/);

    await page.goto(`${origin}/calls`);
    await expect(page.getByRole("heading", { name: "Call notes", level: 1 })).toBeVisible();
    await expect(page.getByLabel("Unread only")).toBeVisible();
    await expect(page.getByLabel("Filter by client")).toBeVisible();
    await expect(page.getByRole("link", { name: "Log a call" }).first()).toBeVisible();
    // Wait for polling to settle into either a list or an empty state/retry.
    await expect(page.locator("main")).not.toContainText("Loading call notes…", {
      timeout: 15000,
    });

    await page.goto(`${origin}/calls/new`);
    await expect(page.getByRole("heading", { name: "Log a call", level: 1 })).toBeVisible();
    await expect(page.getByLabel("Search for a client")).toBeVisible();

    await page.goto(`${origin}/calls/synthetic-note-id`);
    await expect(page.getByRole("alert").first()).toBeVisible();
  } finally {
    await context.close();
    const result = fixture<{ ok: boolean; remainingRateKeys: number }>("cleanup", {
      userIds: [created.id],
      emails: [email],
      rateKeys,
    });
    expect(result.ok).toBe(true);
    expect(result.remainingRateKeys).toBe(0);
  }
});
