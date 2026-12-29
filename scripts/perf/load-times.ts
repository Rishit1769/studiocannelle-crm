import { randomBytes, randomUUID } from "node:crypto";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { createNodePrismaClient } from "../../src/server/db/node-client";
import { hashPassword } from "../../src/server/auth/password";
import { hashRateLimitKey } from "../../src/server/auth/rate-limit";
import { getTestDatabaseUrl } from "../../tests/integration/helpers/test-db";

/**
 * Local-only before/after load-time probe for the main screens.
 * Before = service-worker caching blocked. After = warm service-worker cache.
 * Both contexts disable the browser HTTP cache so the comparison isolates the
 * app's static-asset cache. Run only against a loopback test application.
 */
const SCREENS = ["/", "/clients", "/pipeline", "/calendar", "/follow-ups", "/tasks", "/calls", "/notes", "/invoices"];

async function main() {
  const db = createNodePrismaClient(getTestDatabaseUrl());
  const origin = new URL(process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)) throw new Error("Use a loopback test application.");
  const tag = randomUUID().slice(0, 8);
  const prefix = `perf_load_${tag}_`;
  const email = `perf-load-${tag}@example.test`;
  const password = `Perf-${randomBytes(16).toString("base64url")}9!aA`;
  const ip = `perf-load-${tag}`;
  const rateKeys = await Promise.all([hashRateLimitKey("sign-in-email", email), hashRateLimitKey("sign-in-ip", ip)]);
  let userId: string | undefined;
  const browser = await chromium.launch();
  try {
    const user = await db.user.create({ data: { name: "Synthetic Load Admin", email, state: "ACTIVE", role: "ADMIN", passwordHash: await hashPassword(password), timezone: "Asia/Kolkata" } });
    userId = user.id;
    const now = Date.now();
    await db.client.createMany({
      data: Array.from({ length: 40 }, (_, i) => ({
        id: `${prefix}${i}`,
        clientCode: `L${tag.slice(0, 6)}-${i}`,
        brandName: `Synthetic Load Lead ${i}`,
        normalizedBrandName: `synthetic load lead ${i}`,
        ownerId: userId!,
        createdById: userId!,
        stage: (["NEW", "CONTACTED", "INTERESTED", "NEGOTIATION"] as const)[i % 4]!,
        nextAction: "Follow up",
        nextActionAt: new Date(now + (i % 7) * 86_400_000),
      })),
    });
    await db.contact.createMany({
      data: Array.from({ length: 40 }, (_, i) => ({
        id: `${prefix}contact_${i}`,
        clientId: `${prefix}${i}`,
        name: `Synthetic Contact ${i}`,
        email: `perf-load-${i}-${tag}@example.test`,
        normalizedEmail: `perf-load-${i}-${tag}@example.test`,
        phone: "+91 90000 00000",
        normalizedPhone: "919000000000",
      })),
    });
    await db.task.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({
        clientId: `${prefix}${i}`,
        assigneeId: userId!,
        columnId: "todo",
        title: `Synthetic Load Task ${i}`,
        dueAt: new Date(now + (i % 5) * 86_400_000),
        createdById: userId!,
        position: i,
      })),
    });
    await db.event.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({
        clientId: `${prefix}${i}`,
        createdById: userId!,
        title: `Synthetic Load Meeting ${i}`,
        type: "MEETING",
        startsAt: new Date(now + (i % 5) * 86_400_000 + 3_600_000),
        endsAt: new Date(now + (i % 5) * 86_400_000 + 7_200_000),
      })),
    });
    await db.callLog.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({
        clientId: `${prefix}${i}`,
        contactId: `${prefix}contact_${i}`,
        authorId: userId!,
        calledAt: new Date(now - i * 86_400_000),
        outcome: "INTERESTED",
        discussion: "Synthetic load discussion",
      })),
    });
    await db.generalNote.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({ clientId: `${prefix}${i}`, authorId: userId!, body: "Synthetic load note" })),
    });

    const results: Record<string, { beforeMs: number; afterMs: number; improvementPct: number; beforeTransferKB: number; afterTransferKB: number }> = {};
    const measureContext = async (serviceWorkers: "block" | "allow") => {
      const context: BrowserContext = await browser.newContext({ viewport: { width: 1366, height: 900 }, serviceWorkers, extraHTTPHeaders: { "x-forwarded-for": ip } });
      const page: Page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await page.goto(new URL("/sign-in", origin).href, { waitUntil: "domcontentloaded" });
      await page.getByLabel("Email").waitFor();
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expectPage(page, "/");
      if (serviceWorkers === "allow") {
        await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.locator("main h1").first().waitFor();
      }
      // First pass populates the service worker static cache.
      for (const path of SCREENS) {
        await page.goto(new URL(path, origin).href, { waitUntil: "domcontentloaded" });
        await page.locator("main h1").first().waitFor();
      }
      const measurements: Record<string, { ms: number[]; transferKB: number[] }> = {};
      for (const path of SCREENS) {
        measurements[path] = { ms: [], transferKB: [] };
        for (let run = 0; run < 5; run += 1) {
          const started = performance.now();
          await page.goto(new URL(path, origin).href, { waitUntil: "domcontentloaded" });
          await page.locator("main h1").first().waitFor();
          await page.locator("main .animate-pulse").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => undefined);
          const elapsed = Math.round(performance.now() - started);
          const transfer = await page.evaluate(() => {
            const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
            const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
            return Math.round((resources.reduce((sum, entry) => sum + (entry.transferSize || 0), 0) + (nav?.transferSize || 0)) / 1024);
          });
          measurements[path]!.ms.push(elapsed);
          measurements[path]!.transferKB.push(transfer);
        }
      }
      await context.close();
      return measurements;
    };

    const before = await measureContext("block");
    const after = await measureContext("allow");
    for (const path of SCREENS) {
      const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
      const beforeMs = median(before[path]!.ms);
      const afterMs = median(after[path]!.ms);
      const beforeTransferKB = Math.round(before[path]!.transferKB.reduce((sum, value) => sum + value, 0) / before[path]!.transferKB.length);
      const afterTransferKB = Math.round(after[path]!.transferKB.reduce((sum, value) => sum + value, 0) / after[path]!.transferKB.length);
      results[path] = {
        beforeMs,
        afterMs,
        improvementPct: beforeMs > 0 ? Math.round(((beforeMs - afterMs) / beforeMs) * 1000) / 10 : 0,
        beforeTransferKB,
        afterTransferKB,
      };
    }
    console.log(JSON.stringify({ profile: { clients: 40, contacts: 40, tasks: 20, meetings: 20, calls: 10, notes: 10, viewport: "1366x900", browser: "Chromium", httpCache: "disabled", before: "service-worker blocked", after: "warm service-worker static cache" }, screens: results }, null, 2));
  } finally {
    await browser.close();
    if (userId) {
      const clients = { clientId: { startsWith: prefix } };
      await db.callLog.deleteMany({ where: clients });
      await db.contact.deleteMany({ where: clients });
      await db.task.deleteMany({ where: clients });
      await db.event.deleteMany({ where: clients });
      await db.generalNote.deleteMany({ where: clients });
      await db.client.updateMany({ where: { id: { startsWith: prefix } }, data: { primaryContactId: null } });
      await db.client.deleteMany({ where: { id: { startsWith: prefix } } });
      await db.session.deleteMany({ where: { userId } });
      await db.activityLog.deleteMany({ where: { actorId: userId } });
      await db.authRateLimit.deleteMany({ where: { key: { in: rateKeys } } });
      await db.job.deleteMany({ where: { payload: { path: "$.userId", equals: userId } } }).catch(() => undefined);
      await db.user.delete({ where: { id: userId } });
    }
    await db.$disconnect();
  }
}

async function expectPage(page: Page, path: string) {
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
  await page.goto(new URL(path, page.url()).href, { waitUntil: "domcontentloaded" });
  await page.locator("main h1").first().waitFor();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Load-time probe failed.");
  process.exitCode = 1;
});
