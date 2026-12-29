import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { fixture } from "./helpers/db";

const password = "E2E-Work-Password-42!";

const userIds: string[] = [];
const clientIds: string[] = [];
test.afterAll(() => {
  if (userIds.length) fixture("cleanup", { userIds, clientIds });
});

async function signedIn(page: Page, label: string) {
  const email = `e2e-work-${label}-${randomUUID().slice(0, 8)}@example.test`;
  const created = fixture<{ id?: string; userId?: string }>("create-user", { email, name: `Synthetic ${label}`, state: "ACTIVE", password });
  userIds.push((created.userId ?? created.id)!);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in$/);
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 500 && !response.url().includes("/api/realtime")) errors.push(`${response.status()} ${response.url()}`);
  });
  return errors;
}

test("tasks: create, move by keyboard and control, order persists and a second user sees it", async ({ page, browser }) => {
  const errors = watchErrors(page);
  await signedIn(page, "tasks-a");
  const tag = randomUUID().slice(0, 6);
  const title = `Board task ${tag}`;

  await page.goto("/tasks");
  await page.getByRole("button", { name: "New task" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Create task" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  const inColumn = (target: Page, column: string) => target.getByRole("region", { name: column }).getByRole("button", { name: title, exact: true });
  await expect(inColumn(page, "To Do")).toBeVisible();

  const other = await (await browser.newContext()).newPage();
  await signedIn(other, "tasks-b");
  await other.goto("/tasks");

  // Keyboard drag: pick up with Space, move right, drop.
  await page.getByRole("button", { name: `Drag ${title}` }).focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(200);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(200);
  await page.keyboard.press("Space");
  await expect(inColumn(page, "In Progress")).toBeVisible();

  await page.getByLabel(`Move ${title} to`).selectOption("done");
  await expect(inColumn(page, "Done")).toBeVisible();
  await expect(inColumn(other, "Done")).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(inColumn(page, "Done")).toBeVisible();
  await other.context().close();
  expect(errors).toEqual([]);
});

test("calendar, pipeline, home, inbox and preferences work", async ({ page }) => {
  const errors = watchErrors(page);
  await signedIn(page, "screens");
  const title = `Planning ${randomUUID().slice(0, 6)}`;

  await page.goto("/calendar?new=1");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Starts")).toHaveValue("");
  await dialog.getByLabel("Title").fill(title);
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await dialog.getByLabel("Starts").fill(`${tomorrow}T11:00`);
  await dialog.getByLabel("Ends").fill(`${tomorrow}T12:00`);
  await dialog.getByRole("button", { name: "Create event" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "agenda" }).click();
  await expect(page.getByText(title)).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("link", { name: title })).toBeVisible();

  await page.goto("/calendar");
  await page.getByRole("button", { name: "Timeline" }).click();
  await page.goto("/pipeline");
  await expect(page.getByRole("region", { name: "New", exact: true })).toBeVisible();
  await page.goto("/notifications");
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await page.goto("/settings/notifications");
  await page.getByRole("button", { name: "Save preferences" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await page.goto("/trash");
  await expect(page.getByRole("heading", { name: "Tasks, events, proposals, projects and general notes" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/", "/tasks", "/pipeline", "/calendar"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});

test("projects, client tabs, templates and integration settings work", async ({ page }) => {
  const errors = watchErrors(page);
  await signedIn(page, "delivery");
  const brand = `Delivery ${randomUUID().slice(0, 6)}`;
  const created = await page.request.post("/api/clients", {
    headers: { origin: new URL(page.url()).origin },
    data: {
      brandName: brand,
      ownerId: userIds.at(-1),
      nextAction: "Call",
      nextActionAt: new Date(Date.now() + 86_400_000).toISOString(),
      contacts: [{ name: "Asha", phone: "9876543210" }],
    },
  });
  expect(created.status(), await created.text()).toBeLessThan(300);
  const { client } = (await created.json()) as { client: { id: string } };
  clientIds.push(client.id);

  await page.goto(`/projects?new=1&clientId=${client.id}`);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Project name").fill(`${brand} website`);
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: `${brand} website` })).toBeVisible();

  await page.getByLabel("New checklist item").fill("Collect brief");
  await page.getByRole("region", { name: "Checklist" }).getByRole("button", { name: "Add" }).click();
  // The box ticks once the server has saved it.
  await page.getByRole("checkbox", { name: "Collect brief" }).click();
  await expect(page.getByRole("checkbox", { name: "Collect brief" })).toBeChecked();
  await page.getByLabel("New milestone title").fill("Wireframes");
  await page.getByRole("button", { name: "Add milestone" }).click();
  await page.getByLabel("State of Wireframes").selectOption("DONE");
  await expect(page.getByText("2 of 2 checklist items, milestones and tasks done")).toBeVisible();

  await page.goto(`/clients/${client.id}`);
  await page.getByRole("tab", { name: "Projects" }).click();
  await expect(page.getByRole("link", { name: `${brand} website` })).toBeVisible();
  await page.getByRole("tab", { name: "Connect" }).click();
  await expect(page.getByRole("link", { name: "WhatsApp" })).toHaveAttribute("href", "https://wa.me/919876543210");
  await page.getByLabel("Link label").fill("Drive folder");
  await page.getByLabel("Link address").fill("https://example.test/folder");
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(page.getByRole("link", { name: "Drive folder" })).toBeVisible();

  await page.goto("/settings");
  await expect(page.getByRole("link", { name: "Integrations" })).toHaveCount(0);
  await page.goto("/settings/integrations");
  await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();
  await expect(page.getByText("External calendar and email integrations are disabled.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect" })).toHaveCount(0);
  await page.goto(`/clients/${client.id}`);
  await page.getByRole("tab", { name: "Connect" }).click();
  await expect(page.getByRole("button", { name: "Check my Gmail" })).toHaveCount(0);
  for (const path of ["/settings/email-templates", "/reports", "/proposals", "/settings/templates"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/projects", `/clients/${client.id}`, "/reports", "/proposals"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});
