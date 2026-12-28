import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { fixture } from "./helpers/db";

const password = "E2E-Extras-Password-42!";
const tag = randomUUID().slice(0, 8);
const email = `e2e-extras-${tag}@example.test`;
const userIds: string[] = [];
const clientIds: string[] = [];

test.afterAll(() => {
  if (userIds.length) fixture("cleanup", { userIds, clientIds, emails: [email] });
});

test("log time, share a client view and revoke it", async ({ page, browser }) => {
  const { id } = fixture<{ id: string }>("create-user", { email, name: "Synthetic Extras", state: "ACTIVE", password });
  userIds.push(id);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in$/);

  const headers = { origin: new URL(page.url()).origin };
  const made = await page.request.post("/api/clients", { headers, data: { brandName: `Extras ${tag}`, ownerId: id, nextAction: "Call", nextActionAt: new Date(Date.now() + 86_400_000).toISOString() } });
  expect(made.ok()).toBe(true);
  const clientId = ((await made.json()) as { client: { id: string } }).client.id;
  clientIds.push(clientId);
  const project = await page.request.post("/api/work/projects", { headers, data: { clientId, name: `Site ${tag}`, ownerId: id, serviceIds: [] } });
  const projectId = ((await project.json()) as { id: string }).id;

  await page.goto(`/projects/${projectId}`);
  await page.getByLabel("Date", { exact: true }).fill("2026-12-01");
  await page.getByLabel("Hours").fill("1.5");
  await page.getByRole("button", { name: "Log time" }).click();
  await expect(page.getByText("1h 30m in total")).toBeVisible();

  await page.getByLabel("Who it is for").fill("Client contact");
  await page.getByRole("button", { name: "Create client link" }).click();
  const link = await page.getByLabel("Copy this link now; it is not shown again").inputValue();

  // A visitor with no session sees the project and nothing else of the workspace.
  const visitor = await (await browser.newContext()).newPage();
  const response = await visitor.goto(new URL(link).pathname);
  expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
  await expect(visitor.getByRole("heading", { name: `Site ${tag}` })).toBeVisible();
  await expect(visitor.getByRole("navigation")).toHaveCount(0);

  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Revoke link for Client contact" }).click();
  await expect(page.getByText("Revoked.")).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "This link is not available" })).toBeVisible();
  await visitor.context().close();
});
