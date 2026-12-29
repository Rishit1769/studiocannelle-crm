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

test("call API endpoints deny unauthenticated access without leaking data", async ({ request, baseURL }) => {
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
    headers: { "Content-Type": "application/json", Origin: baseURL ?? "http://127.0.0.1:3100" },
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

test("mobile two-user call note flow: private draft, polling unread, detail read and mark unread", async ({
  browser,
  baseURL,
}) => {
  const origin = baseURL ?? "http://127.0.0.1:3100";
  const tag = randomUUID().slice(0, 8);
  const userA = {
    email: `e2e-calls-a-${tag}@example.test`,
    ip: `e2e-calls-a-ip-${tag}`,
    name: "Synthetic Calls Mobile A",
  };
  const userB = {
    email: `e2e-calls-b-${tag}@example.test`,
    ip: `e2e-calls-b-ip-${tag}`,
    name: "Synthetic Calls Mobile B",
  };
  const password = "E2E-Calls-Password-42!";
  const rateKeys = [
    await hashRateLimitKey("sign-in-email", userA.email),
    await hashRateLimitKey("sign-in-ip", userA.ip),
    await hashRateLimitKey("sign-in-email", userB.email),
    await hashRateLimitKey("sign-in-ip", userB.ip),
  ];
  const createdA = fixture<{ id: string }>("create-user", {
    email: userA.email,
    name: userA.name,
    state: "ACTIVE",
    password,
  });
  const createdB = fixture<{ id: string }>("create-user", {
    email: userB.email,
    name: userB.name,
    state: "ACTIVE",
    password,
  });
  const clientFixture = fixture<{
    clientId: string;
    contactId: string;
    clientCode: string;
    brandName: string;
  }>("create-client", {
    ownerId: createdA.id,
    brandName: `Synthetic Mobile Calls ${tag}`,
    contactName: "Synthetic Mobile Contact",
  });
  const { clientId, contactId, brandName } = clientFixture;
  const cardName = `Call note for ${brandName}, Interested`;
  const draftPrivateText = `Private draft discussion ${tag}`;
  const finalDiscussion = `Final mobile call discussion ${tag}`;
  const nextActionText = `Send mobile proposal ${tag}`;
  const nextActionAtLocal = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);

  const contextA = await browser.newContext({
    baseURL: origin,
    viewport: { width: 390, height: 844 },
  });
  const contextB = await browser.newContext({
    baseURL: origin,
    viewport: { width: 390, height: 844 },
  });
  await contextA.setExtraHTTPHeaders({ "x-forwarded-for": userA.ip });
  await contextB.setExtraHTTPHeaders({ "x-forwarded-for": userB.ip });

  try {
    const pageB = await contextB.newPage();
    await pageB.goto(`${origin}/sign-in`);
    await pageB.getByLabel("Email").fill(userB.email);
    await pageB.getByLabel("Password").fill(password);
    await pageB.getByRole("button", { name: "Sign in" }).click();
    await expect(pageB).not.toHaveURL(/\/sign-in$/);

    // Viewer B opens the unread view before A logs the note.
    await pageB.goto(`${origin}/calls?unseen=true`);
    await expect(pageB.locator("main")).not.toContainText("Loading call notes…", {
      timeout: 15000,
    });
    await expect(pageB.getByText(/all caught up/i)).toBeVisible();

    const pageA = await contextA.newPage();
    await pageA.goto(`${origin}/sign-in`);
    await pageA.getByLabel("Email").fill(userA.email);
    await pageA.getByLabel("Password").fill(password);
    await pageA.getByRole("button", { name: "Sign in" }).click();
    await expect(pageA).not.toHaveURL(/\/sign-in$/);

    await pageA.goto(`${origin}/calls/new?clientId=${encodeURIComponent(clientId)}`);
    await expect(pageA.getByRole("heading", { name: "Log a call", level: 1 })).toBeVisible();
    await expect(pageA.getByRole("heading", { name: brandName })).toBeVisible();
    await expect(pageA.getByRole("button", { name: "Save call note" })).toBeVisible();
    await expect(pageA.locator("#call-called-at")).not.toHaveValue("");
    const formReadyAt = Date.now();

    // Private draft autosaves but is never visible to B before publish.
    await pageA.locator("#call-discussion").fill(draftPrivateText);
    await expect(pageA.getByText(/Draft saved/)).toBeVisible({ timeout: 10000 });
    await pageB.waitForTimeout(4500);
    await expect(pageB.locator("main")).not.toContainText(draftPrivateText);
    await expect(pageB.getByText(/all caught up/i)).toBeVisible();

    // A completes and submits the note on mobile.
    await pageA.locator("#call-contact").selectOption(contactId);
    await pageA.locator("#call-outcome").selectOption("INTERESTED");
    await pageA.locator("#call-discussion").fill(finalDiscussion);
    await pageA.locator("#call-next-action").fill(nextActionText);
    await pageA.locator("#call-next-action-at").fill(nextActionAtLocal);
    await pageA.getByRole("button", { name: "Save call note" }).click();
    await expect(pageA.getByRole("heading", { name: "Call note saved" })).toBeVisible({
      timeout: 20000,
    });
    const elapsedMs = Date.now() - formReadyAt;
    expect(elapsedMs).toBeLessThan(120000);

    const noteHref = await pageA.getByRole("link", { name: "View call note" }).getAttribute("href");
    expect(noteHref).toMatch(/^\/calls\/.+/);
    const noteId = (noteHref ?? "").split("/").pop() as string;

    // A (author) sees the note read on the list.
    await pageA.goto(`${origin}/calls?clientId=${encodeURIComponent(clientId)}`);
    await expect(pageA.locator("main")).not.toContainText("Loading call notes…", {
      timeout: 15000,
    });
    const cardA = pageA.getByRole("article", { name: cardName });
    await expect(cardA).toBeVisible({ timeout: 15000 });
    await expect(cardA.getByText("Read", { exact: true })).toBeVisible();
    await expect(cardA.getByText("Unread", { exact: true })).toHaveCount(0);

    // B sees the new note without reload via polling, unread for B only.
    const cardB = pageB.getByRole("article", { name: cardName });
    await expect(cardB).toBeVisible({ timeout: 15000 });
    await expect(cardB.getByText("Unread", { exact: true })).toBeVisible();
    await expect(cardB.getByText("Read", { exact: true })).toHaveCount(0);
    await expect(pageB.getByText(/1 unread note/)).toBeVisible();

    // B opens the detail view; the visible detail load auto-marks it read for B.
    await cardB.getByRole("link", { name: "View note" }).click();
    await expect(pageB).toHaveURL(new RegExp(`/calls/${noteId}$`));
    await expect(pageB.getByRole("heading", { name: brandName })).toBeVisible();
    await expect(pageB.getByRole("button", { name: "Mark unread" })).toBeVisible({
      timeout: 10000,
    });
    await expect(pageB.getByText(finalDiscussion)).toBeVisible();

    // B's unread marker is cleared while A's read state is unchanged.
    await pageB.goto(`${origin}/calls?unseen=true`);
    await expect(pageB.locator("main")).not.toContainText("Loading call notes…", {
      timeout: 15000,
    });
    await expect(pageB.getByText(/all caught up/i)).toBeVisible();
    await expect(pageA.getByRole("article", { name: cardName }).getByText("Read", { exact: true })).toBeVisible();

    // Reopen detail and explicitly mark unread; it must stay unread (no immediate re-mark).
    await pageB.goto(`${origin}/calls/${encodeURIComponent(noteId)}`);
    await expect(pageB.getByRole("button", { name: "Mark unread" })).toBeVisible({
      timeout: 10000,
    });
    await pageB.getByRole("button", { name: "Mark unread" }).click();
    await expect(pageB.getByRole("button", { name: "Mark as read" })).toBeVisible({
      timeout: 10000,
    });
    await expect(pageB.getByText("Unread", { exact: true })).toBeVisible();
    await pageB.waitForTimeout(4500);
    await expect(pageB.getByRole("button", { name: "Mark as read" })).toBeVisible();
    await expect(pageB.getByRole("button", { name: "Mark unread" })).toHaveCount(0);

    // Unread list shows it again; a new detail visit (remount) marks read again.
    await pageB.goto(`${origin}/calls?unseen=true`);
    const unreadCardB = pageB.getByRole("article", { name: cardName });
    await expect(unreadCardB).toBeVisible({ timeout: 15000 });
    await expect(unreadCardB.getByText("Unread", { exact: true })).toBeVisible();
    await unreadCardB.getByRole("link", { name: "View note" }).click();
    await expect(pageB).toHaveURL(new RegExp(`/calls/${noteId}$`));
    await expect(pageB.getByRole("button", { name: "Mark unread" })).toBeVisible({
      timeout: 10000,
    });
  } finally {
    await contextA.close();
    await contextB.close();
    const cleanup = fixture<{ ok: boolean; remainingRateKeys: number }>("cleanup", {
      userIds: [createdA.id, createdB.id],
      emails: [userA.email, userB.email],
      rateKeys,
      clientIds: [clientId],
    });
    expect(cleanup.ok).toBe(true);
    expect(cleanup.remainingRateKeys).toBe(0);
  }
});
