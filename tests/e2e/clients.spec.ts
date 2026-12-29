import { randomUUID } from "node:crypto";
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { fixture } from "./helpers/db";
import { hashRateLimitKey } from "../../src/server/auth/rate-limit";

async function signIn(page: Page, origin: string, email: string, password: string) {
  await page.goto(`${origin}/sign-in`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in$/);
}

test("client pages redirect unauthenticated visitors to sign-in", async ({ page }) => {
  for (const path of ["/clients", "/clients/new", "/clients/import", "/clients/synthetic-id"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  }
});

test("client API endpoints deny unauthenticated access without leaking data", async ({ request, baseURL }) => {
  for (const path of [
    "/api/clients",
    "/api/clients?view=open",
    "/api/clients/saved-views",
    "/api/clients/export?scope=workspace",
    "/api/clients/members",
    "/api/clients/services",
  ]) {
    const response = await request.get(path);
    expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toContain("no-store");
  }

  const mutation = await request.post("/api/clients", {
    headers: { "Content-Type": "application/json", Origin: baseURL ?? "http://127.0.0.1:3100" },
    data: {},
  });
  expect(mutation.status()).toBe(401);
  expect(mutation.headers()["cache-control"]).toContain("no-store");
});

test("mobile lead add under 60s, list/detail verification, second admin edit and Trash cleanup", async ({
  browser,
  baseURL,
}) => {
  const origin = baseURL ?? "http://127.0.0.1:3100";
  const tag = randomUUID().slice(0, 8);
  const userA = {
    email: `e2e-clients-a-${tag}@example.test`,
    ip: `e2e-clients-a-ip-${tag}`,
    name: `Synthetic Clients Owner A ${tag}`,
  };
  const userB = {
    email: `e2e-clients-b-${tag}@example.test`,
    ip: `e2e-clients-b-ip-${tag}`,
    name: `Synthetic Clients Admin B ${tag}`,
  };
  const password = "E2E-Clients-Password-42!";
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

  const brandName = `Synthetic UI Lead ${tag}`;
  const contactName = `Synthetic UI Contact ${tag}`;
  const contactEmail = `ui-contact-${tag}@example.test`;
  const nextAction = `Send UI proposal ${tag}`;
  const updatedAction = `Updated by admin B ${tag}`;
  const futureLocal = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);

  let clientId: string | null = null;
  let contextA: BrowserContext | null = null;
  let contextB: BrowserContext | null = null;

  try {
    contextA = await browser.newContext({
      baseURL: origin,
      viewport: { width: 390, height: 844 },
    });
    contextB = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1280, height: 900 },
    });
    await contextA.setExtraHTTPHeaders({ "x-forwarded-for": userA.ip });
    await contextB.setExtraHTTPHeaders({ "x-forwarded-for": userB.ip });

    const pageA = await contextA.newPage();
    await signIn(pageA, origin, userA.email, password);

    await pageA.goto(`${origin}/clients`);
    await expect(pageA.getByRole("heading", { name: "Clients", level: 1 })).toBeVisible();
    await expect(pageA.getByRole("link", { name: "New lead" })).toBeVisible();

    await pageA.goto(`${origin}/clients/new`);
    await expect(pageA.getByRole("heading", { name: "New lead", level: 1 })).toBeVisible();
    await expect(pageA.getByLabel("Brand name")).toBeVisible();
    const formReadyAt = Date.now();

    await pageA.getByLabel("Brand name").fill(brandName);
    await pageA.getByLabel("Contact name").fill(contactName);
    await pageA.getByLabel("Contact phone").fill("+91 90000 12345");
    await pageA.getByLabel("Contact email").fill(contactEmail);
    await pageA.getByLabel("All of the above").check();
    await pageA.getByLabel("Owner", { exact: true }).selectOption(createdA.id);
    await pageA.getByLabel("Priority", { exact: true }).selectOption("HOT");
    await pageA.getByLabel("Next action", { exact: true }).fill(nextAction);
    await pageA.getByLabel(/Next action date/).fill(futureLocal);
    await pageA.getByRole("button", { name: "Save lead" }).click();

    await expect
      .poll(() => new URL(pageA.url()).pathname, { timeout: 20000 })
      .not.toBe("/clients/new");
    clientId = new URL(pageA.url()).pathname.split("/").pop() ?? null;
    expect(clientId).toBeTruthy();
    const elapsedMs = Date.now() - formReadyAt;
    expect(elapsedMs).toBeLessThan(60000);

    await expect(pageA.getByRole("heading", { name: brandName, level: 1 })).toBeVisible();
    await expect(pageA.getByText(contactName).first()).toBeVisible();
    await expect(pageA.getByText("Brand Identity").first()).toBeVisible();
    await expect(pageA.getByRole("link", { name: "Log call" })).toBeVisible();
    const storedDraftKeys = await pageA.evaluate(() =>
      Object.keys(window.sessionStorage).filter((key) => key.startsWith("sc:clients:")),
    );
    expect(storedDraftKeys).toEqual([]);

    // List verification: search, open view from Home query state, and mobile card.
    await pageA.goto(`${origin}/clients?view=open&search=${encodeURIComponent(brandName)}`);
    await expect(pageA.getByRole("heading", { name: "Clients", level: 1 })).toBeVisible();
    await expect(pageA.getByRole("link", { name: brandName })).toBeVisible({ timeout: 15000 });
    await expect(pageA).toHaveURL(/view=open/);

    // Second admin edits the client detail and a contact on desktop.
    const pageB = await contextB.newPage();
    await signIn(pageB, origin, userB.email, password);
    await pageB.goto(`${origin}/clients/${encodeURIComponent(clientId ?? "")}`);
    await expect(pageB.getByRole("heading", { name: brandName, level: 1 })).toBeVisible();
    await pageB.getByLabel("Next action", { exact: true }).fill(updatedAction);
    await pageB.getByLabel("Priority", { exact: true }).selectOption("WARM");
    await pageB.getByRole("button", { name: "Save changes" }).click();
    await expect(pageB.getByText("Client details saved.")).toBeVisible({ timeout: 15000 });
    await expect(pageB.getByText(updatedAction).first()).toBeVisible();

    await pageB.getByRole("button", { name: "Edit contact" }).first().click();
    await pageB.locator('input[id^="contact-edit-"][id$="-title"]').fill("Creative Director");
    await pageB.getByRole("button", { name: "Save contact" }).click();
    await expect(pageB.getByText("Contact updated.")).toBeVisible({ timeout: 15000 });
    await expect(pageB.getByText("Creative Director")).toBeVisible();

    // First admin reloads and sees the edits.
    await pageA.goto(`${origin}/clients/${encodeURIComponent(clientId ?? "")}`);
    await expect(pageA.getByRole("heading", { name: brandName, level: 1 })).toBeVisible();
    await expect(pageA.getByText(updatedAction).first()).toBeVisible();
    await expect(pageA.getByText("Creative Director")).toBeVisible();

    // Move to Trash with confirmation and verify restore link.
    await pageB.getByRole("button", { name: "Move to Trash" }).click();
    await pageB.getByRole("button", { name: "Confirm move to Trash" }).click();
    await expect(pageB.getByRole("heading", { name: "Client moved to Trash" })).toBeVisible({
      timeout: 15000,
    });
    await expect(pageB.getByRole("link", { name: "Open Trash to restore" })).toHaveAttribute(
      "href",
      "/trash",
    );
  } finally {
    if (contextA) await contextA.close();
    if (contextB) await contextB.close();
    const cleanup = fixture<{ ok: boolean; remainingRateKeys: number }>("cleanup", {
      userIds: [createdA.id, createdB.id],
      emails: [userA.email, userB.email],
      rateKeys,
      ...(clientId ? { clientIds: [clientId] } : {}),
    });
    expect(cleanup.ok).toBe(true);
    expect(cleanup.remainingRateKeys).toBe(0);
  }
});

test("desktop quick edit, saved views CRUD and do-not-contact guard", async ({
  browser,
  baseURL,
}) => {
  const origin = baseURL ?? "http://127.0.0.1:3100";
  const tag = randomUUID().slice(0, 8);
  const email = `e2e-clients-edit-${tag}@example.test`;
  const ip = `e2e-clients-edit-ip-${tag}`;
  const password = "E2E-Clients-Password-42!";
  const rateKeys = [
    await hashRateLimitKey("sign-in-email", email),
    await hashRateLimitKey("sign-in-ip", ip),
  ];
  const created = fixture<{ id: string }>("create-user", {
    email,
    name: `Synthetic Clients Editor ${tag}`,
    state: "ACTIVE",
    password,
  });
  const brandName = `Synthetic Edit Brand ${tag}`;
  const clientFixture = fixture<{ clientId: string; contactId: string; clientCode: string }>(
    "create-client",
    {
      ownerId: created.id,
      brandName,
      contactName: "Synthetic Edit Contact",
    },
  );
  const { clientId } = clientFixture;
  const viewName = `Hot view ${tag}`;
  const renamedView = `Hot view renamed ${tag}`;
  const futureLocal = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);

  let context: BrowserContext | null = null;
  try {
    context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1280, height: 900 },
    });
    await context.setExtraHTTPHeaders({ "x-forwarded-for": ip });
    const page = await context.newPage();
    await signIn(page, origin, email, password);

    await page.goto(`${origin}/clients?search=${encodeURIComponent(brandName)}`);
    await expect(page.getByRole("link", { name: brandName }).first()).toBeVisible({
      timeout: 15000,
    });

    // Inline quick edit updates stage-adjacent fields with expectedVersion.
    await page.getByRole("button", { name: "Quick edit" }).first().click();
    const editor = page.getByRole("form", { name: `Quick edit ${brandName}` });
    await expect(editor).toBeVisible();
    await editor.getByLabel("Priority").selectOption("HOT");
    await editor.getByLabel("Next action", { exact: true }).fill(`Inline follow-up ${tag}`);
    await editor.getByLabel(/Next action date/).fill(futureLocal);
    await editor.getByRole("button", { name: "Save quick edit" }).click();
    await expect(page.getByText(new RegExp(`${brandName} updated\\.`))).toBeVisible({
      timeout: 15000,
    });

    // Saved view create, restore, optimistic update and delete.
    await page
      .getByRole("group", { name: "Default views" })
      .getByRole("button", { name: "Hot leads" })
      .click();
    await page.getByLabel("Saved view name").fill(viewName);
    await page.getByRole("button", { name: "Save as new view" }).click();
    await expect(page.getByText(new RegExp(`Saved view "${viewName}" created\\.`))).toBeVisible();
    await expect(page.getByRole("button", { name: viewName, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page).toHaveURL(/view=hot/);

    await page.getByLabel("Saved view name").fill(renamedView);
    await page.getByRole("button", { name: "Update view" }).click();
    await expect(
      page.getByText(new RegExp(`Saved view "${renamedView}" updated\\.`)),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: renamedView, exact: true })).toBeVisible();

    // A concurrent external edit advances updatedAt; the stale UI token must be
    // rejected with 409, reload the latest views, and allow a clean retry.
    const listForRace = await context.request.get(`${origin}/api/clients/saved-views`);
    expect(listForRace.ok()).toBe(true);
    const raceView = (
      (await listForRace.json()) as {
        views?: Array<{ id: string; name: string; updatedAt: string }>;
      }
    ).views?.find((view) => view.name === renamedView);
    expect(raceView).toBeTruthy();
    const externalPatch = await context.request.patch(
      `${origin}/api/clients/saved-views/${encodeURIComponent(raceView!.id)}`,
      {
        headers: { Origin: origin, "Content-Type": "application/json" },
        data: {
          expectedUpdatedAt: raceView!.updatedAt,
          sort: { by: "nextActionAt", order: "asc" },
        },
      },
    );
    expect(externalPatch.status()).toBe(200);
    await page.getByLabel("Saved view name").fill(renamedView);
    await page.getByRole("button", { name: "Update view" }).click();
    await expect(page.getByText(/changed elsewhere/)).toBeVisible();
    await page.getByRole("button", { name: "Update view" }).click();
    await expect(
      page.getByText(new RegExp(`Saved view "${renamedView}" updated\\.`)),
    ).toBeVisible();

    await page
      .getByRole("group", { name: "Default views" })
      .getByRole("button", { name: "All", exact: true })
      .click();
    await page.getByRole("button", { name: renamedView, exact: true }).click();
    await expect(page.getByRole("button", { name: renamedView, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByRole("button", { name: `Delete ${renamedView}`, exact: true }).click();
    await page.getByRole("button", { name: "Confirm delete" }).click();
    await expect(page.getByText("Saved view deleted.")).toBeVisible();
    await expect(page.getByRole("button", { name: renamedView, exact: true })).toHaveCount(0);

    // Do-not-contact requires reason + confirmation and blocks call initiation.
    await page.goto(`${origin}/clients/${encodeURIComponent(clientId)}`);
    await expect(page.getByRole("heading", { name: brandName, level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Log call" })).toBeVisible();
    await page.getByLabel(/Do not contact \(blocks call initiation/).check();
    await page.getByLabel("Reason (required for any change)").fill("Requested no calls");
    await page.getByLabel(/I confirm this do-not-contact change/).check();
    await page.getByRole("button", { name: "Save do-not-contact change" }).click();
    await expect(page.getByText("Do-not-contact updated and recorded.")).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText("Calls blocked — do not contact")).toBeVisible();
    await expect(page.getByRole("link", { name: "Log call" })).toHaveCount(0);
  } finally {
    if (context) {
      try {
        const response = await context.request.get(`${origin}/api/clients/saved-views`);
        if (response.ok()) {
          const data = (await response.json()) as {
            views?: Array<{ id: string; name: string; updatedAt: string }>;
          };
          for (const view of data.views ?? []) {
            if (view.name === viewName || view.name === renamedView) {
              await context.request.delete(
                `${origin}/api/clients/saved-views/${encodeURIComponent(view.id)}`,
                {
                  headers: { Origin: origin, "Content-Type": "application/json" },
                  data: { expectedUpdatedAt: view.updatedAt },
                },
              );
            }
          }
        }
      } catch {
        // Best-effort saved view cleanup; the fixture cleanup below still reports its own result.
      }
      await context.close();
    }
    const cleanup = fixture<{ ok: boolean; remainingRateKeys: number }>("cleanup", {
      userIds: [created.id],
      emails: [email],
      rateKeys,
      clientIds: [clientId],
    });
    expect(cleanup.ok).toBe(true);
    expect(cleanup.remainingRateKeys).toBe(0);
  }
});

test("import CSV UI supports editable mapping, preview confirmation and commit result", async ({
  browser,
  baseURL,
}) => {
  const origin = baseURL ?? "http://127.0.0.1:3100";
  const tag = randomUUID().slice(0, 8);
  const email = `e2e-clients-import-${tag}@example.test`;
  const ip = `e2e-clients-import-ip-${tag}`;
  const colleagueEmail = `e2e-clients-import-colleague-${tag}@example.test`;
  const colleagueIp = `e2e-clients-import-colleague-ip-${tag}`;
  const password = "E2E-Clients-Password-42!";
  const rateKeys = [
    await hashRateLimitKey("sign-in-email", email),
    await hashRateLimitKey("sign-in-ip", ip),
    await hashRateLimitKey("sign-in-email", colleagueEmail),
    await hashRateLimitKey("sign-in-ip", colleagueIp),
  ];
  const created = fixture<{ id: string }>("create-user", {
    email,
    name: `Synthetic Clients Import ${tag}`,
    state: "ACTIVE",
    password,
  });
  const colleague = fixture<{ id: string }>("create-user", { email: colleagueEmail, name: "Synthetic Colleague", state: "ACTIVE", password });
  const brandName = `Synthetic Import Brand ${tag}`;
  const contactName = "Imported Contact";
  const contactEmail = `imported-contact-${tag}@example.test`;
  const contactPhone = `+91 9${String(Date.now()).slice(-9)}`;
  const batchIds: string[] = [];
  const importedClientIds: string[] = [];
  let context: BrowserContext | null = null;
  let colleagueContext: BrowserContext | null = null;
  try {
    context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 390, height: 844 },
    });
    await context.setExtraHTTPHeaders({ "x-forwarded-for": ip });
    const page = await context.newPage();
    await signIn(page, origin, email, password);

    await page.goto(`${origin}/clients/import`);
    await expect(
      page.getByRole("heading", { name: "Import clients CSV", level: 1 }),
    ).toBeVisible();
    const csv = `Brand Name,Contact,Contact Phone,Contact Email,Owner,Next Action,Next Action At\n${brandName},${contactName},${contactPhone},${contactEmail},${email},Call imported lead,2030-01-01T10:00:00.000Z`;
    await page.getByLabel("CSV content").fill(csv.replace("Brand Name", "Organisation"));
    await page.getByRole("button", { name: "Preview CSV" }).click();
    await expect(page.getByRole("alert").filter({ hasText: 'Required field "brandName"' })).toBeVisible();
    await expect(page.getByRole("heading", { name: "2. Column mapping" })).toBeVisible();
    await page.getByLabel("Organisation", { exact: true }).selectOption("brandName");
    const manualPreviewPromise = page.waitForResponse((response) => response.url().endsWith("/api/clients/import/preview") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Apply changes & re-preview" }).click();
    const manualPreview = await manualPreviewPromise;
    expect(manualPreview.status()).toBe(200);
    batchIds.push((await manualPreview.json()).batchId);
    await expect(page.getByText(/1 valid · 0 with errors/)).toBeVisible();
    await page.getByLabel("CSV content").fill(csv);

    const firstPreviewPromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/clients/import/preview") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Preview CSV" }).click();
    const firstPreview = await firstPreviewPromise;
    expect(firstPreview.status()).toBe(200);
    const firstPreviewBody = (await firstPreview.json()) as { batchId: string };
    expect(firstPreviewBody.batchId).toBeTruthy();
    batchIds.push(firstPreviewBody.batchId);

    await expect(page.getByRole("heading", { name: "2. Column mapping" })).toBeVisible();
    await page.getByLabel("I have reviewed the preview", { exact: false }).check();
    await page.getByLabel("Contact", { exact: true }).selectOption("contactName");
    await expect(page.getByRole("button", { name: "Commit import" })).toBeDisabled();
    await expect(
      page.getByText("Import settings changed. Apply them to refresh the preview before committing."),
    ).toBeVisible();
    const rePreviewPromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/clients/import/preview") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Apply changes & re-preview" }).click();
    const rePreview = await rePreviewPromise;
    expect(rePreview.status()).toBe(200);
    const rePreviewBody = (await rePreview.json()) as { batchId: string };
    expect(rePreviewBody.batchId).toBeTruthy();
    expect(rePreviewBody.batchId).not.toBe(firstPreviewBody.batchId);
    batchIds.push(rePreviewBody.batchId);

    await expect(page.getByText(/1 valid · 0 with errors/)).toBeVisible();
    await page.getByLabel(/I have reviewed the preview/).check();
    const commitPromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/clients/import/commit") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Commit import" }).click();
    const commit = await commitPromise;
    expect(commit.status()).toBe(200);
    const commitBody = (await commit.json()) as {
      state: string;
      importedClientIds: string[];
    };
    expect(commitBody.state).toBe("COMPLETED");
    expect(commitBody.importedClientIds).toHaveLength(1);
    importedClientIds.push(...commitBody.importedClientIds);
    const importedClientId = commitBody.importedClientIds[0]!;

    await expect(page.getByText(/Import completed: 1 of 1 rows imported/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Imported client 1" })).toHaveAttribute(
      "href",
      `/clients/${importedClientId}`,
    );

    const repeatedPreviewPromise = page.waitForResponse((response) => response.url().endsWith("/api/clients/import/preview") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Re-preview CSV" }).click();
    const repeatedPreview = await repeatedPreviewPromise;
    expect(repeatedPreview.status()).toBe(200);
    batchIds.push((await repeatedPreview.json()).batchId);
    await expect(page.getByText(/1 with duplicate warnings/)).toBeVisible();
    await page.getByLabel(/I have reviewed the preview/).check();
    await context.setOffline(true);
    await page.getByRole("button", { name: "Commit import" }).click();
    await expect(page.getByRole("button", { name: "Retry commit (same batch)" })).toBeVisible();
    await context.setOffline(false);
    await page.getByRole("button", { name: "Retry commit (same batch)" }).click();
    await expect(page.getByText(/Import completed: 0 of 1 rows imported, 1 duplicates skipped/)).toBeVisible();

    await page.goto(`${origin}/clients/${encodeURIComponent(importedClientId)}`);
    await expect(page.getByRole("heading", { name: brandName, level: 1 })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText(contactName).first()).toBeVisible();
    await expect(page.getByText(contactEmail).first()).toBeVisible();
    await page.getByRole("tab", { name: "General notes" }).click();
    await page.getByLabel("New note").fill("Synthetic imported client note");
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByText("Synthetic imported client note", { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole("tab", { name: "General notes" }).click();
    await expect(page.getByText("Synthetic imported client note", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Complete follow-up" }).click();
    await page.getByLabel("Next action", { exact: true }).fill("Second follow-up");
    await page.getByLabel(/Next due date/).fill("2030-01-02T10:00");
    await page.getByRole("button", { name: "Complete and schedule" }).click();
    await expect(page.getByText("Second follow-up", { exact: true })).toBeVisible();
    await page.goto(`${origin}/follow-ups`);
    await expect(page.getByText("Call imported lead", { exact: true })).toBeVisible();
    await page.screenshot({ path: "test-results/synthetic-followups.png", fullPage: true });

    colleagueContext = await browser.newContext({ baseURL: origin });
    await colleagueContext.setExtraHTTPHeaders({ "x-forwarded-for": colleagueIp });
    const other = await colleagueContext.newPage();
    await signIn(other, origin, colleagueEmail, password);
    await other.goto(`${origin}/clients/${importedClientId}`);
    await expect(other.getByRole("heading", { name: brandName })).toBeVisible();
    await expect(other.getByText("Second follow-up", { exact: true })).toBeVisible();
    await other.getByRole("tab", { name: "General notes" }).click();
    await expect(other.getByText("Synthetic imported client note", { exact: true })).toBeVisible();
    await expect(other.getByText(`Synthetic Clients Import ${tag}`, { exact: false }).first()).toBeVisible();
    const calendar = await other.request.get(`${origin}/api/work/calendar?from=2030-01-01T00:00:00Z&to=2030-01-03T00:00:00Z&clientId=${importedClientId}`);
    expect(calendar.status()).toBe(200);
    expect((await calendar.json()).items).toContainEqual(expect.objectContaining({ kind: "followup", clientId: importedClientId, title: `${brandName}: Second follow-up` }));
    await other.getByRole("tab", { name: "Overview" }).click();
    await other.getByRole("button", { name: "Move to Trash" }).click();
    await other.getByRole("button", { name: "Confirm move to Trash" }).click();
    await expect(other.getByRole("heading", { name: "Client moved to Trash" })).toBeVisible();
    await other.goto(`${origin}/trash`);
    const trashItem = other.getByRole("listitem").filter({ hasText: brandName });
    await trashItem.getByRole("button", { name: "Restore", exact: true }).click();
    await trashItem.getByRole("button", { name: "Confirm restore" }).click();
    await expect(other.getByText(/Client restored\./i)).toBeVisible();
    await other.goto(`${origin}/clients/${importedClientId}`);
    await expect(other.getByText("Second follow-up", { exact: true })).toBeVisible();
    await other.getByRole("tab", { name: "General notes" }).click();
    await expect(other.getByText("Synthetic imported client note", { exact: true })).toBeVisible();
    await other.goto(`${origin}/follow-ups`);
    await expect(other.getByText("Call imported lead", { exact: true })).toBeVisible();
  } finally {
    if (context) await context.close();
    if (colleagueContext) await colleagueContext.close();
    const cleanup = fixture<{ ok: boolean; remainingRateKeys: number }>("cleanup", {
      userIds: [created.id, colleague.id],
      emails: [email, colleagueEmail],
      rateKeys,
      ...(importedClientIds.length > 0 ? { clientIds: importedClientIds } : {}),
      ...(batchIds.length > 0 ? { importBatchIds: batchIds } : {}),
    });
    expect(cleanup.ok).toBe(true);
    expect(cleanup.remainingRateKeys).toBe(0);
  }
});

test("lead-sheet import asks for a follow-up date and shows each conversion", async ({ page }) => {
  const tag = randomUUID().slice(0, 8);
  const email = `e2e-leadsheet-${tag}@example.test`;
  const ip = `e2e-leadsheet-ip-${tag}`;
  const password = "E2E-Clients-Password-42!";
  const rateKeys = [await hashRateLimitKey("sign-in-email", email), await hashRateLimitKey("sign-in-ip", ip)];
  const user = fixture<{ id: string }>("create-user", { email, name: `Synthetic Sheet ${tag}`, state: "ACTIVE", password });
  const batchIds: string[] = [];
  try {
    await page.context().setExtraHTTPHeaders({ "x-forwarded-for": ip });
    await signIn(page, "", email, password);
    await page.goto("/clients/import");
    await page.getByLabel("CSV content").fill(`Business name,Priority,Status,What to pitch,Next follow-up,Owner\nSheet ${tag},A - Call first,Not contacted,Pitch identity,,${email}`);
    const preview = async (button: string) => {
      const response = page.waitForResponse((r) => r.url().endsWith("/api/clients/import/preview"));
      await page.getByRole("button", { name: button }).click();
      batchIds.push((await (await response).json()).batchId);
    };
    await preview("Preview CSV");
    await expect(page.getByText(/0 valid · 1 with errors/)).toBeVisible();
    await page.getByLabel("Follow-up date for rows without one (optional)").fill("2030-01-15");
    await expect(page.getByRole("button", { name: "Commit import" })).toBeDisabled();
    await preview("Apply changes & re-preview");
    await expect(page.getByText(/1 valid · 0 with errors/)).toBeVisible();
    await expect(page.getByText('Priority "A - Call first" imports as HOT.')).toBeVisible();
    await expect(page.getByText("No follow-up date in the file: using 2030-01-15.")).toBeVisible();
  } finally {
    fixture("cleanup", { userIds: [user.id], emails: [email], batchIds, rateKeys });
  }
});
