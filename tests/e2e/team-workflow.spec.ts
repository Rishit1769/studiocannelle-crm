import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { fixture } from "./helpers/db";

const password = "E2E-Work-Password-42!";

async function signedIn(page: Page, label: string) {
  const email = `e2e-work-${label}-${randomUUID().slice(0, 8)}@example.test`;
  fixture("create-user", { email, name: `Synthetic ${label}`, state: "ACTIVE", password });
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
  await expect(page.getByRole("heading", { name: "Tasks, events, proposals and projects" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/", "/tasks", "/pipeline", "/calendar"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});
