import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { fixture } from "./helpers/db";

const password = "E2E-Admin-Password-42!";
const tag = randomUUID().slice(0, 8);
const adminEmail = `e2e-admin-${tag}@example.test`;
const memberEmail = `e2e-admin-member-${tag}@example.test`;
const userIds: string[] = [];

test.afterAll(() => {
  if (userIds.length) fixture("cleanup", { userIds, emails: [adminEmail, memberEmail] });
});

test("rename a stage and the studio, then invite a member", async ({ page }) => {
  const created = fixture<{ id: string }>("create-user", { email: adminEmail, name: "Synthetic Admin", state: "ACTIVE", password });
  userIds.push(created.id);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(adminEmail);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in$/);

  await page.goto("/settings");
  const studio = page.getByLabel("Studio name");
  const won = page.getByLabel("Name for “Won”");
  const save = page.getByRole("button", { name: "Save studio settings" });
  await studio.fill("Synthetic Studio");
  await won.fill("Signed");
  await Promise.all([page.waitForEvent("load"), save.click()]);
  await expect(page.getByText("Synthetic Studio").first()).toBeVisible();
  await page.goto("/pipeline");
  await expect(page.getByRole("region", { name: "Signed" })).toBeVisible();

  // Put the shared defaults back for the other specs.
  await page.goto("/settings");
  await studio.fill("Studio CRM");
  await won.fill("Won");
  // Saving reloads the page; wait for that before typing into another form.
  await Promise.all([page.waitForEvent("load"), save.click()]);
  await expect(won).toHaveValue("Won");

  await page.getByLabel("Name", { exact: true }).fill("Invited Person");
  await page.getByLabel("Email", { exact: true }).fill(memberEmail);
  await page.getByRole("button", { name: "Add member" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Your password").fill(password);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog.getByLabel("One-time link")).toHaveValue(/\/activate\?token=/);
  const members = (await (await page.request.get("/api/work/members")).json()) as { items: { id: string; email: string }[] };
  userIds.push(members.items.find((m) => m.email === memberEmail)!.id);
  await dialog.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "New invite link for Invited Person" }).click();
  await dialog.getByLabel("Your password").fill("not-the-password");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Password verification failed");
});
