import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { fixture } from "./helpers/db";

const password = "E2E-Onboarding-Password-42!";
const userIds: string[] = [];
test.afterAll(() => {
  if (userIds.length) fixture("cleanup", { userIds, clientIds: [] });
});

test("six-step onboarding walks all steps and remembers completion", async ({ page }) => {
  const email = `e2e-onboarding-${randomUUID().slice(0, 8)}@example.test`;
  const created = fixture<{ id: string }>("create-user", { email, name: "Synthetic Onboarding", state: "ACTIVE", password });
  userIds.push(created.id);

  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in$/);

  await page.getByRole("link", { name: "Onboarding · 6 steps" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.getByRole("heading", { name: "Welcome to your CRM" })).toBeVisible();
  await expect(page.getByText("Onboarding · Step 1 of 6")).toBeVisible();
  await expect(page.getByRole("button", { name: "Back" })).toBeDisabled();

  const headings = [
    "Welcome to your CRM",
    "Add and import clients",
    "Work your pipeline and follow-ups",
    "Plan your calendar and tasks",
    "Capture calls, notes and invoices",
    "You are ready to go",
  ];
  for (let index = 1; index < headings.length; index += 1) {
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByRole("heading", { name: headings[index] })).toBeVisible();
    await expect(page.getByText(`Onboarding · Step ${index + 1} of 6`)).toBeVisible();
  }

  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("heading", { name: headings[4] })).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Go to Home" }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.localStorage.getItem("studio-crm-onboarding-complete"))).toBe("1");
});
