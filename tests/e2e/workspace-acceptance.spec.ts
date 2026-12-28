import { randomUUID } from "node:crypto";
import { test, expect, type Page, type Locator } from "@playwright/test";
import { fixture } from "./helpers/db";
import { hashRateLimitKey } from "../../src/server/auth/rate-limit";

async function tabTo(page: Page, target: Locator, maxTabs = 100): Promise<void> {
  for (let index = 0; index < maxTabs; index += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("Could not reach the target element using Tab alone.");
}

test("keyboard-only accessible skip/navigation, global search and quick-add flows", async ({
  browser,
  baseURL,
}) => {
  const origin = baseURL ?? "http://127.0.0.1:3100";
  const tag = randomUUID().slice(0, 8);
  const email = `e2e-keyboard-${tag}@example.test`;
  const ip = `e2e-keyboard-ip-${tag}`;
  const password = "E2E-Keyboard-Password-42!";
  const rateKeys = [
    await hashRateLimitKey("sign-in-email", email),
    await hashRateLimitKey("sign-in-ip", ip),
  ];
  const createdUser = fixture<{ id: string }>("create-user", {
    email,
    name: `Synthetic Keyboard Admin ${tag}`,
    state: "ACTIVE",
    password,
  });
  const leadA = fixture<{ clientId: string; brandName: string }>("create-client", {
    ownerId: createdUser.id,
    brandName: `Keyboard Search Lead ${tag} Alpha`,
    contactName: `Keyboard Contact ${tag}`,
  });
  const leadB = fixture<{ clientId: string; brandName: string }>("create-client", {
    ownerId: createdUser.id,
    brandName: `Keyboard Search Lead ${tag} Beta`,
    contactName: `Keyboard Contact Beta ${tag}`,
  });
  const clientIds = [leadA.clientId, leadB.clientId];
  let context: Awaited<ReturnType<typeof browser.newContext>> | null = null;

  try {
    context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1280, height: 900 },
    });
    await context.setExtraHTTPHeaders({ "x-forwarded-for": ip });
    const page = await context.newPage();

    // Keyboard-only sign-in: Tab reaches Email, Password and Sign in.
    await page.goto(`${origin}/sign-in`);
    await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Email")).toBeFocused();
    await page.keyboard.type(email);
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Password")).toBeFocused();
    await page.keyboard.type(password);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).not.toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

    // Skip link is the first tab stop and moves focus to main content.
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "Skip to main content" });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main-content$/);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.id ?? ""))
      .toBe("main-content");

    // Reload to reset tab order, then Tab-only to the Clients navigation link.
    await page.goto(`${origin}/`);
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
    const clientsNav = page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Clients", exact: true });
    await tabTo(page, clientsNav);
    await expect(clientsNav).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/clients$/);
    await expect(page.getByRole("heading", { name: "Clients", level: 1 })).toBeVisible();

    // Keyboard-only global search: type, ArrowDown/ArrowUp, Enter to open.
    const searchInput = page.getByRole("combobox", { name: "Search workspace" });
    await tabTo(page, searchInput);
    await expect(searchInput).toBeFocused();
    const query = `Keyboard Search Lead ${tag}`;
    await page.keyboard.type(query, { delay: 5 });
    await expect(searchInput).toHaveAttribute("aria-expanded", "true");
    const results = page.getByRole("listbox", { name: "Search results" });
    await expect(results).toBeVisible();
    const options = results.getByRole("option");
    await expect(options).toHaveCount(2);

    const firstActive = await searchInput.getAttribute("aria-activedescendant");
    expect(firstActive).toBeTruthy();
    await page.keyboard.press("ArrowDown");
    const secondActive = await searchInput.getAttribute("aria-activedescendant");
    expect(secondActive).toBeTruthy();
    expect(secondActive).not.toBe(firstActive);
    await page.keyboard.press("ArrowUp");
    await expect(searchInput).toHaveAttribute("aria-activedescendant", firstActive!);

    const selectedId = await searchInput.getAttribute("aria-activedescendant");
    expect(selectedId).toBeTruthy();
    const selectedOption = page.locator(`[id="${selectedId}"]`);
    const selectedHref = await selectedOption.getAttribute("href");
    expect(selectedHref).toMatch(/^\/clients\/.+/);
    const expectedTitle =
      selectedHref === `/clients/${leadA.clientId}`
        ? leadA.brandName
        : selectedHref === `/clients/${leadB.clientId}`
          ? leadB.brandName
          : "";
    expect(expectedTitle).not.toBe("");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${selectedHref!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
    await expect(page.getByRole("heading", { name: expectedTitle, level: 1 })).toBeVisible();

    // Keyboard-only quick-add menu: Enter opens, arrows move, Escape restores
    // focus to the trigger, then Enter opens and activates "New lead".
    const quickAdd = page.getByRole("button", { name: "Quick add" });
    await tabTo(page, quickAdd);
    await expect(quickAdd).toBeFocused();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "Quick add" });
    await expect(menu).toBeVisible();
    await expect(quickAdd).toHaveAttribute("aria-expanded", "true");
    const newLeadItem = menu.getByRole("menuitem", { name: /New lead/ });
    const callNoteItem = menu.getByRole("menuitem", { name: /Call note/ });
    await expect(newLeadItem).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(callNoteItem).toBeFocused();
    for (const name of [/Task/, /Meeting/]) {
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem", { name })).toBeFocused();
    }
    await page.keyboard.press("ArrowDown");
    await expect(newLeadItem).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(quickAdd).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await expect(newLeadItem).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/clients\/new$/);
    await expect(page.getByRole("heading", { name: "New lead", level: 1 })).toBeVisible();
    const brandInput = page.getByLabel("Brand name");
    await expect(brandInput).toBeVisible();
    await tabTo(page, page.getByLabel("Owner", { exact: true }));
    // The quick-add destination form is fully keyboard-reachable and labelled.
    await expect(page.getByLabel("Owner", { exact: true })).toBeFocused();
  } finally {
    if (context) await context.close();
    const cleanup = fixture<{ ok: boolean; remainingRateKeys: number }>("cleanup", {
      userIds: [createdUser.id],
      emails: [email],
      rateKeys,
      clientIds,
    });
    expect(cleanup.ok).toBe(true);
    expect(cleanup.remainingRateKeys).toBe(0);
  }
});
