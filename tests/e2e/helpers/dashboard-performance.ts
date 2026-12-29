import { randomBytes, randomUUID } from "node:crypto";
import { chromium } from "@playwright/test";
import { createNodePrismaClient } from "@/server/db/node-client";
import { hashPassword } from "@/server/auth/password";
import { hashRateLimitKey } from "@/server/auth/rate-limit";
import { getTestDatabaseUrl } from "../../integration/helpers/test-db";

/** Explicit local-only timing probe. Run after the regular browser suite. */
async function main() {
  const db = createNodePrismaClient(getTestDatabaseUrl());
  const origin = new URL(process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)) throw new Error("Use a loopback test application.");
  const tag = randomUUID().slice(0, 8);
  const prefix = `perf_browser_${tag}_`;
  const email = `perf-browser-${tag}@example.test`;
  const password = `Perf-${randomBytes(16).toString("base64url")}9!aA`;
  const ip = `perf-browser-${tag}`;
  const rateKeys = await Promise.all([hashRateLimitKey("sign-in-email", email), hashRateLimitKey("sign-in-ip", ip)]);
  const now = Date.now();
  const stages = ["NEW", "CONTACTED", "INTERESTED", "PROPOSAL_SENT", "NEGOTIATION"] as const;
  let userId: string | undefined;
  const browser = await chromium.launch();
  try {
    const user = await db.user.create({ data: { name: "Synthetic Performance Admin", email, state: "ACTIVE", role: "ADMIN", passwordHash: await hashPassword(password), timezone: "Asia/Kolkata" } });
    userId = user.id;
    for (let start = 0; start < 5000; start += 500) {
      await db.client.createMany({ data: Array.from({ length: 500 }, (_, offset) => {
        const i = start + offset;
        return { id: `${prefix}${i}`, clientCode: `P${tag.slice(0, 6)}-${i}`, brandName: `Synthetic Performance Lead ${i}`, normalizedBrandName: `synthetic performance lead ${i}`, ownerId: user.id, createdById: user.id, stage: stages[i % stages.length]!, nextAction: "Send a recap", nextActionAt: new Date(now + ((i % 30) - 15) * 86_400_000), ...(i < 1000 ? { lastContactedAt: new Date(now - 86_400_000) } : {}) };
      }) });
    }
    await db.contact.createMany({ data: Array.from({ length: 1500 }, (_, i) => ({ id: `${prefix}contact_${i}`, clientId: `${prefix}${i}`, name: `Synthetic Contact ${i}`, email: `probe-${i}-${tag}@example.test`, normalizedEmail: `probe-${i}-${tag}@example.test` })) });
    await db.callLog.createMany({ data: Array.from({ length: 1000 }, (_, i) => ({ clientId: `${prefix}${i}`, contactId: `${prefix}contact_${i}`, authorId: user.id, calledAt: new Date(now - (i % 14) * 86_400_000), outcome: "INTERESTED", discussion: "Synthetic discussion", needsTeamInput: i % 10 === 0 })) });
    await db.task.createMany({ data: Array.from({ length: 500 }, (_, i) => ({ clientId: `${prefix}${i}`, assigneeId: user.id, columnId: "todo", title: `Synthetic Task ${i}`, dueAt: new Date(now + ((i % 14) - 7) * 86_400_000), createdById: user.id, position: i })) });
    await db.event.createMany({ data: Array.from({ length: 250 }, (_, i) => ({ clientId: `${prefix}${i}`, createdById: user.id, title: `Synthetic Meeting ${i}`, type: "MEETING", startsAt: new Date(now + (i % 7) * 86_400_000 + 3600000), endsAt: new Date(now + (i % 7) * 86_400_000 + 7200000) })) });
    await db.generalNote.createMany({ data: Array.from({ length: 250 }, (_, i) => ({ clientId: `${prefix}${i}`, authorId: user.id, body: "Synthetic note" })) });
    await db.followUpCompletion.createMany({ data: Array.from({ length: 125 }, (_, i) => ({ clientId: `${prefix}${i}`, actorId: user.id, dueAt: new Date(now - 86_400_000), completedAt: new Date(now), action: "Synthetic prior follow-up" })) });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { "x-forwarded-for": ip } });
    const page = await context.newPage();
    await page.goto(new URL("/sign-in", origin).href);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("heading", { name: "Home", exact: true }).waitFor();
    const timings: number[] = [];
    for (let trial = 0; trial < 3; trial += 1) {
      const start = performance.now();
      await page.goto(origin.href, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Home", exact: true }).waitFor();
      await page.getByRole("button", { name: "Quick add" }).click();
      await page.getByRole("menuitem", { name: /New lead/ }).waitFor();
      timings.push(Math.round(performance.now() - start));
      await page.keyboard.press("Escape");
    }
    const detailStart = performance.now();
    await page.goto(new URL(`/clients/${prefix}0`, origin).href, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Synthetic Performance Lead 0" }).waitFor();
    await page.getByText("Send a recap", { exact: true }).first().waitFor();
    await page.getByText("New", { exact: true }).first().waitFor();
    const statusMs = Math.round(performance.now() - detailStart);
    await context.close();
    console.log(JSON.stringify({ profile: { clients: 5000, contacts: 1500, calls: 1000, tasks: 500, meetings: 250, notes: 250, followUpCompletions: 125, viewport: "1440x900", browser: "Chromium", target: "navigation through successful Quick add interaction" }, dashboardMs: timings, detailStatusVisibleMs: statusMs, pass: timings.every((ms) => ms < 2000) && statusMs < 30000 }, null, 2));
    if (timings.some((ms) => ms >= 2000) || statusMs >= 30000) process.exitCode = 1;
  } finally {
    await browser.close();
    if (userId) {
      await db.callLog.deleteMany({ where: { authorId: userId } });
      await db.contact.deleteMany({ where: { clientId: { startsWith: prefix } } });
      await db.task.deleteMany({ where: { createdById: userId } });
      await db.event.deleteMany({ where: { createdById: userId } });
      await db.client.deleteMany({ where: { id: { startsWith: prefix }, createdById: userId } });
      await db.session.deleteMany({ where: { userId } });
      await db.activityLog.deleteMany({ where: { actorId: userId } });
      await db.authRateLimit.deleteMany({ where: { key: { in: rateKeys } } });
      await db.user.delete({ where: { id: userId } });
    }
    await db.$disconnect();
  }
}
main().catch(() => { console.error("Isolated dashboard performance probe failed."); process.exitCode = 1; });
