import { test, expect } from "@playwright/test";

test("root entry redirects unauthenticated visitors to sign-in", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();
});

test("sign-in page exposes recovery link and recovery explains offline links", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Account recovery" }).click();
  await expect(page).toHaveURL(/\/recover$/);
  await expect(page.getByRole("heading", { name: "Account recovery" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Request recovery" })).toBeVisible();
  await expect(page.getByText(/contact your administrator directly/i)).toBeVisible();
});

test("activation without a token shows invalid link", async ({ page }) => {
  await page.goto("/activate");
  await expect(page.getByRole("heading", { name: "Activate account" })).toBeVisible();
  await expect(page.getByText("This link is invalid or has expired.")).toBeVisible();
});

test("cross-origin auth mutations are rejected", async ({ request }) => {
  const response = await request.post("/api/auth/sign-out", {
    headers: { "Content-Type": "application/json", Origin: "https://evil.example.test" },
    data: {},
  });
  expect(response.status()).toBe(403);
  expect(await response.json()).toEqual({ error: "Request origin not allowed." });

  const recovery = await request.post("/api/auth/recovery-request", {
    headers: { "Content-Type": "application/json", Origin: "https://evil.example.test" },
    data: { email: "nobody@example.test" },
  });
  expect(recovery.status()).toBe(403);
});

test("non-JSON auth mutations are rejected", async ({ request }) => {
  const response = await request.post("/api/auth/sign-in", {
    headers: { "Content-Type": "text/plain" },
    data: "email=x",
  });
  expect(response.status()).toBe(415);
});

test("health endpoint returns ok", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.ok()).toBeTruthy();
  expect(await response.json()).toEqual({ status: "ok", service: "studiocanelle-crm" });
});
