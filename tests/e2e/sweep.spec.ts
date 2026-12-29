import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { fixture } from "./helpers/db";

/**
 * Cross-cutting checks: every API route refuses anonymous callers, and every
 * screen loads cleanly, passes automated accessibility rules and fits a phone.
 */

const password = "E2E-Sweep-Password-42!";
const userIds: string[] = [];
const clientIds: string[] = [];
test.afterAll(() => {
  if (userIds.length) fixture("cleanup", { userIds, clientIds });
});

/** Routes that are public on purpose; each has its own token or credential check. */
const PUBLIC = [/^\/api\/health$/, /^\/api\/auth\//, /^\/api\/public\//];

function routeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? routeFiles(join(directory, entry.name)) : entry.name === "route.ts" ? [join(directory, entry.name)] : [],
  );
}

function protectedRoutes(): { method: string; path: string }[] {
  const direct = routeFiles("src/app/api")
    .filter((file) => !file.includes("[..."))
    .flatMap((file) => {
      const path = `/${file.replace(/^src\/app\//, "").replace(/\/route\.ts$/, "").replace(/\[[^\]]+\]/g, "missing")}`;
      const methods = [...readFileSync(file, "utf8").matchAll(/export (?:async function|const) (GET|POST|PUT|PATCH|DELETE)\b/g)];
      return methods.map((match) => ({ method: match[1]!, path }));
    });
  // The catch-all work API declares its routes as "METHOD path" keys.
  const work = readdirSync("src/server/api")
    .flatMap((file) => [...readFileSync(join("src/server/api", file), "utf8").matchAll(/^  "(GET|POST|PUT|PATCH|DELETE) ([^"]+)":/gm)])
    .map((match) => ({ method: match[1]!, path: `/api/work/${match[2]!.replace(/:/g, "missing")}` }));
  return [...direct, ...work].filter((route) => !PUBLIC.some((pattern) => pattern.test(route.path)));
}

test("every non-public API route refuses an anonymous caller", async ({ request, baseURL }) => {
  const routes = protectedRoutes();
  expect(routes.length).toBeGreaterThan(90);
  const open: string[] = [];
  for (const { method, path } of routes) {
    const response = await request.fetch(path, {
      method,
      maxRedirects: 0,
      headers: { Origin: baseURL!, ...(method === "GET" ? {} : { "Content-Type": "application/json" }) },
      ...(method === "GET" ? {} : { data: {} }),
    });
    // Browser navigations (Google OAuth) are redirected to sign-in instead.
    const redirected = [302, 303, 307].includes(response.status()) && (response.headers().location ?? "").includes("/sign-in");
    if (![401, 403].includes(response.status()) && !redirected) open.push(`${method} ${path} -> ${response.status()}`);
  }
  expect(open).toEqual([]);
});

async function signIn(page: Page): Promise<string> {
  const email = `e2e-sweep-${randomUUID().slice(0, 8)}@example.test`;
  const created = fixture<{ id: string }>("create-user", { email, name: "Synthetic Sweeper", state: "ACTIVE", password });
  userIds.push(created.id);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/sign-in$/);
  return created.id;
}

async function seed(page: Page, baseURL: string, ownerId: string) {
  const post = async <T>(path: string, data: unknown): Promise<T> => {
    const response = await page.request.post(path, { headers: { Origin: baseURL }, data });
    expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
    return (await response.json()) as T;
  };
  const soon = new Date(Date.now() + 2 * 86_400_000);
  const brandName = `Sweep Brand With A Deliberately Long Name ${randomUUID().slice(0, 6)}`;
  const { client } = await post<{ client: { id: string } }>("/api/clients", {
    brandName,
    ownerId,
    nextAction: "Send the deck",
    nextActionAt: soon.toISOString(),
    estimatedValue: "250000",
    contacts: [{ name: "Synthetic Person", phone: `+91 9${String(Date.now()).slice(-9)}`, email: `p-${randomUUID().slice(0, 6)}@example.test` }],
  });
  clientIds.push(client.id);
  await post("/api/work/tasks", { title: "Sweep task", columnId: "todo", clientId: client.id, assigneeId: ownerId, dueAt: soon.toISOString() });
  await post("/api/work/events", {
    type: "MEETING", title: "Sweep meeting", clientId: client.id, attendeeIds: [ownerId],
    startsAt: soon.toISOString(), endsAt: new Date(soon.getTime() + 3_600_000).toISOString(),
  });
  await post("/api/work/proposals", { clientId: client.id, scope: "Brand refresh", amount: "120000" });
  const project = await post<{ id: string }>("/api/work/projects", {
    clientId: client.id, name: "Sweep project", ownerId, serviceIds: [], deadline: soon.toISOString(),
  });
  return { clientId: client.id, projectId: project.id };
}

const screens = {
  desktop: { viewport: { width: 1440, height: 900 }, colorScheme: "light" as const },
  phone: { viewport: { width: 375, height: 740 }, colorScheme: "light" as const },
  "desktop in dark mode": { viewport: { width: 1440, height: 900 }, colorScheme: "dark" as const },
};

for (const [name, { viewport, colorScheme }] of Object.entries(screens)) {
  test(`every screen loads cleanly, is accessible and fits on ${name}`, async ({ page, baseURL }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme });
    const ownerId = await signIn(page);
    const { clientId, projectId } = await seed(page, baseURL!, ownerId);
    const paths = [
      "/", "/clients", "/clients/new", "/clients/import", `/clients/${clientId}`, "/pipeline", "/calendar", "/tasks", "/notes", "/follow-ups",
      "/calls", `/calls/new?clientId=${clientId}`, "/proposals", "/projects", `/projects/${projectId}`, "/reports",
      "/invoices", "/trash", "/notifications", "/settings", "/settings/notifications", "/settings/templates",
      "/settings/email-templates", "/settings/integrations", "/settings/activity",
    ];
    const problems: string[] = [];
    let current = "";
    page.on("pageerror", (error) => problems.push(`${current} page error: ${error.message}`));
    page.on("console", (message) => {
      // The realtime socket needs the Worker runtime; `next start` has no Durable Object.
      if (message.type() === "error" && !message.text().includes("realtime")) problems.push(`${current} console: ${message.text()}`);
    });
    page.on("response", (response) => {
      if (response.status() >= 500 && !response.url().includes("/api/realtime")) {
        problems.push(`${current} ${response.status()} ${response.url()}`);
      }
    });

    for (const path of paths) {
      current = path.replace(clientId, ":client").replace(projectId, ":project");
      const response = await page.goto(path);
      if (!response?.ok()) problems.push(`${current} returned ${response?.status()}`);
      await expect(page.locator("main h1").first()).toBeVisible();
      // Wait for client-side data to replace the loading placeholders.
      await expect(page.locator("main .animate-pulse")).toHaveCount(0, { timeout: 15_000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 1) {
        const widest = await page.evaluate(() =>
          [...document.querySelectorAll("body *")]
            .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
            .slice(-4)
            .map((el) => `${el.tagName}.${el.className.toString().slice(0, 60)}`),
        );
        problems.push(`${current} is ${overflow}px wider than the screen: ${widest.join(" ; ")}`);
      }
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      for (const violation of violations) {
        // FullCalendar labels each day cell by its date alone; axe's experimental
        // label-in-name rule flags that third-party markup.
        if (violation.id === "label-content-name-mismatch" && violation.nodes.every((node) => node.html.includes("fc-daygrid-day"))) continue;
        const where = violation.nodes.slice(0, 3).map((node) => node.html.slice(0, 160)).join(" | ");
        problems.push(`${current} axe ${violation.id} (${violation.nodes.length}): ${where}`);
      }
      if (process.env.SWEEP_SHOTS) {
        await page.screenshot({ path: `${process.env.SWEEP_SHOTS}/${name}-${current.replace(/[^a-z0-9]+/gi, "_")}.png`, fullPage: true });
      }
    }
    expect(problems).toEqual([]);
  });
}
