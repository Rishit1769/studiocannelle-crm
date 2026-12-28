import { randomUUID } from "node:crypto";
import { test, expect, type BrowserContext } from "@playwright/test";
import { fixture } from "./helpers/db";
import { hashRateLimitKey } from "../../src/server/auth/rate-limit";

type Fixture = {
  userIds: string[];
  emails: string[];
  rateKeys: Set<string>;
};

function newFixture(): Fixture {
  return { userIds: [], emails: [], rateKeys: new Set() };
}

async function trackRate(f: Fixture, scope: string, identifier: string): Promise<void> {
  f.rateKeys.add(await hashRateLimitKey(scope, identifier));
}

function cleanup(f: Fixture): number {
  const result = fixture<{ ok: boolean; remainingRateKeys: number }>("cleanup", {
    userIds: f.userIds,
    emails: f.emails,
    rateKeys: [...f.rateKeys],
  });
  expect(result.ok).toBe(true);
  expect(result.remainingRateKeys).toBe(0);
  return result.remainingRateKeys;
}

function uniqueEmail(label: string): string {
  return `e2e-auth-${label}-${randomUUID()}@example.test`;
}

function uniqueIp(): string {
  return `e2e-ip-${randomUUID()}`;
}

function createFixtures(f: Fixture) {
  return {
    pending(label: string) {
      const email = uniqueEmail(label);
      const created = fixture<{ id: string }>("create-user", {
        email,
        name: "Synthetic E2E Pending",
        state: "PENDING",
      });
      f.userIds.push(created.id);
      f.emails.push(email);
      return { id: created.id, email };
    },
    active(label: string, password = "E2E-Password-42!") {
      const email = uniqueEmail(label);
      const created = fixture<{ id: string }>("create-user", {
        email,
        name: "Synthetic E2E Active",
        state: "ACTIVE",
        password,
      });
      f.userIds.push(created.id);
      f.emails.push(email);
      return { id: created.id, email, password };
    },
    inactive(label: string, password = "E2E-Password-42!") {
      const email = uniqueEmail(label);
      const created = fixture<{ id: string }>("create-user", {
        email,
        name: "Synthetic E2E Inactive",
        state: "INACTIVE",
        password,
      });
      f.userIds.push(created.id);
      f.emails.push(email);
      return { id: created.id, email, password };
    },
    invite(email: string) {
      return fixture<{ token: string; tokenHash: string }>("create-invite", { email });
    },
    user(id: string) {
      return fixture<{ state: string; activated: boolean; hasPasswordHash: boolean }>("get-user", {
        id,
      });
    },
    tokenSummary(identifier: string, purpose: "INVITE" | "RECOVERY") {
      return fixture<{ total: number; unconsumed: number }>("token-summary", {
        identifier,
        purpose,
      });
    },
    sessions(userId: string) {
      return fixture<{ total: number; revoked: number; active: number }>("session-summary", {
        userId,
      });
    },
    rateKeys(keys: string[]) {
      return fixture<{ count: number }>("rate-key-count", { keys });
    },
  };
}

async function useClientIp(context: BrowserContext, ip: string): Promise<void> {
  await context.setExtraHTTPHeaders({ "x-forwarded-for": ip, "cf-connecting-ip": ip });
}

test("token pages send no-store and no-referrer headers", async ({ request }) => {
  for (const path of [
    "/activate?token=synthetic-token-value",
    "/recover?token=synthetic-token-value",
  ]) {
    const response = await request.get(path);
    expect(response.status()).toBe(200);
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    expect(response.headers()["cache-control"]).toContain("no-store");
  }
});

test("pending synthetic member activates through the browser against the test database", async ({
  page,
  context,
}) => {
  const f = newFixture();
  const helpers = createFixtures(f);
  const ip = uniqueIp();
  await useClientIp(context, ip);
  const pending = helpers.pending("activate");
  await trackRate(f, "activate-ip", ip);
  try {
    const invite = helpers.invite(pending.email);
    await trackRate(f, "activate-token", invite.tokenHash);

    const response = await page.goto(`/activate?token=${encodeURIComponent(invite.token)}`);
    expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
    expect(response?.headers()["cache-control"]).toContain("no-store");

    const newPassword = "Activated-Password-42!";
    await page.getByLabel("New password").fill(newPassword);
    await page.getByLabel("Confirm password").fill(newPassword);
    await page.getByRole("button", { name: "Activate account" }).click();

    await expect(page.getByRole("status")).toContainText("Your account is active");
    await expect(page.getByRole("link", { name: "Continue to sign in" })).toBeVisible();

    const updated = helpers.user(pending.id);
    expect(updated.state).toBe("ACTIVE");
    expect(updated.hasPasswordHash).toBe(true);
    expect(updated.activated).toBe(true);
    expect(helpers.tokenSummary(pending.email, "INVITE")).toEqual({
      total: 1,
      unconsumed: 0,
    });
    expect(helpers.rateKeys([...f.rateKeys]).count).toBe(2);
  } finally {
    cleanup(f);
  }
});

test("active synthetic member signs in, receives secure session cookie, accesses workspace, and sign-out revokes it", async ({
  page,
  context,
  baseURL,
}) => {
  const f = newFixture();
  const helpers = createFixtures(f);
  const ip = uniqueIp();
  await useClientIp(context, ip);
  const active = helpers.active("signin");
  await trackRate(f, "sign-in-email", active.email);
  await trackRate(f, "sign-in-ip", ip);
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(active.email);
    await page.getByLabel("Password").fill(active.password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
    await expect(page.getByText(active.email)).toBeVisible();

    const cookies = await context.cookies(baseURL);
    const sessionCookie = cookies.find((c) => c.name === "__Secure-authjs.session-token");
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie!.httpOnly).toBe(true);
    expect(sessionCookie!.secure).toBe(true);
    expect(sessionCookie!.sameSite).toBe("Lax");
    expect(sessionCookie!.path).toBe("/");
    const remainingHours = (sessionCookie!.expires - Date.now() / 1000) / 3600;
    expect(remainingHours).toBeGreaterThan(7.8);
    expect(remainingHours).toBeLessThanOrEqual(8.1);
    const oldCookieName = sessionCookie!.name;
    const oldCookieValue = sessionCookie!.value;
    expect(oldCookieValue.length).toBeGreaterThan(20);

    // HttpOnly cookie is not readable from page script.
    const pageCookies = await page.evaluate(() => document.cookie);
    expect(pageCookies).not.toContain("__Secure-authjs.session-token");
    expect(helpers.rateKeys([...f.rateKeys]).count).toBe(2);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

    const afterCookies = await context.cookies(baseURL);
    expect(afterCookies.some((c) => c.name === "__Secure-authjs.session-token")).toBe(false);

    expect(helpers.sessions(active.id)).toEqual({ total: 1, revoked: 1, active: 0 });

    // Replaying the revoked session cookie no longer reaches the workspace.
    const replay = await context.request.get("/", {
      headers: { Cookie: `${oldCookieName}=${oldCookieValue}` },
      maxRedirects: 0,
    });
    expect([302, 303, 307, 308]).toContain(replay.status());
    expect(replay.headers()["location"]).toBe("/sign-in");
  } finally {
    cleanup(f);
  }
});

test("unknown and inactive accounts are denied generically through the browser", async ({
  page,
  context,
  baseURL,
}) => {
  const f = newFixture();
  const helpers = createFixtures(f);
  const ip = uniqueIp();
  await useClientIp(context, ip);
  const inactive = helpers.inactive("inactive");
  const unknownEmail = uniqueEmail("unknown");
  await trackRate(f, "sign-in-email", inactive.email);
  await trackRate(f, "sign-in-email", unknownEmail);
  await trackRate(f, "sign-in-ip", ip);
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(inactive.email);
    await page.getByLabel("Password").fill(inactive.password);
    const [inactiveResponse] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/api/auth/sign-in") && r.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    expect(inactiveResponse.status()).toBe(401);
    await expect(page.locator("form p[role='alert']")).toHaveText("Invalid email or password.");
    await expect(page).toHaveURL(/\/sign-in$/);

    await page.getByLabel("Email").fill(unknownEmail);
    await page.getByLabel("Password").fill("Unknown-Password-42!");
    const [unknownResponse] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/api/auth/sign-in") && r.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    expect(unknownResponse.status()).toBe(401);
    await expect(page.locator("form p[role='alert']")).toHaveText("Invalid email or password.");
    await expect(page).toHaveURL(/\/sign-in$/);

    const cookies = await context.cookies(baseURL);
    expect(cookies.some((c) => c.name === "__Secure-authjs.session-token")).toBe(false);
    expect(helpers.sessions(inactive.id).total).toBe(0);
    expect(helpers.rateKeys([...f.rateKeys]).count).toBe(3);
  } finally {
    cleanup(f);
  }
});

test("oversized sign-in passwords are denied generically without creating a session", async ({
  request,
  baseURL,
}) => {
  const f = newFixture();
  const helpers = createFixtures(f);
  const ip = uniqueIp();
  const active = helpers.active("oversized");
  const unknownEmail = uniqueEmail("oversized-unknown");
  await trackRate(f, "sign-in-email", active.email);
  await trackRate(f, "sign-in-email", unknownEmail);
  await trackRate(f, "sign-in-ip", ip);
  try {
    const oversized = "A".repeat(200_000);
    for (const email of [active.email, unknownEmail]) {
      const response = await request.post("/api/auth/sign-in", {
        headers: {
          "Content-Type": "application/json",
          Origin: baseURL!,
          "x-forwarded-for": ip,
          "cf-connecting-ip": ip,
        },
        data: { email, password: oversized },
      });
      expect(response.status()).toBe(401);
      expect(await response.json()).toEqual({ error: "Invalid email or password." });
    }
    expect(helpers.sessions(active.id).total).toBe(0);
    expect(helpers.user(active.id).state).toBe("ACTIVE");
    expect(helpers.rateKeys([...f.rateKeys]).count).toBe(3);
  } finally {
    cleanup(f);
  }
});
