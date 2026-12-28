import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateClient } from "@/server/services/clients";
import { externalEventId, syncCalendar, listSyncConflicts, resolveSyncConflict } from "@/server/services/integrations/calendar";
import { completeConsent, createState, disconnect, encrypt, readState, type GoogleConfig } from "@/server/services/integrations/oauth";
import { createEvent, updateEvent } from "@/server/services/work/events";
import { createProposal, listProposals, updateProposal } from "@/server/services/work/proposals";
import { computeReport, getReport, reportCsv } from "@/server/services/work/reports";
import { runScheduler } from "@/server/services/work/scheduler";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;
let ids: string[];
const actor = (i = 0) => ({ userId: ids[i]! });

beforeAll(async () => {
  fx = workFixtures();
  ids = (await Promise.all([fx.user(), fx.user(), fx.user(), fx.user()])).map((u) => u.id);
});
afterAll(async () => fx.cleanup());

describe("reports", () => {
  it("reconciles against a hand-counted fixture", async () => {
    const owner = await fx.user();
    const mine = { userId: owner.id };
    const services = [{ key: "brand_identity" }, { key: "digital_experiences" }, { key: "creative_direction" }];
    const contacts = [{ name: "Contact" }];
    // Three services sharing 100.00: 33.3334 + 33.3333 + 33.3333.
    const multi = await fx.client(owner.id, { contacts, services, estimatedValue: "100", source: "Referral" });
    const lost = await fx.client(owner.id, { source: "Referral", estimatedValue: "50" });
    const won = await fx.client(owner.id, { source: "Website", estimatedValue: "70" });
    await updateClient(fx.prisma, mine, lost.id, { expectedVersion: lost.version, stage: "LOST", lostReason: "BUDGET" });
    await updateClient(fx.prisma, mine, won.id, { expectedVersion: won.version, stage: "PROPOSAL_SENT" });
    await updateClient(fx.prisma, mine, won.id, { expectedVersion: won.version + 1, stage: "WON" });

    const empty = await getReport(fx.prisma, mine, { memberId: owner.id });
    expect(empty.totals).toMatchObject({ calls: 0, connectRate: null, meetingsBooked: 0, won: 1, lost: 1 });

    for (const outcome of ["NO_ANSWER", "INTERESTED", "MEETING_BOOKED", "WRONG_NUMBER"] as const) {
      await fx.prisma.callLog.create({
        data: { clientId: multi.id, contactId: multi.contacts[0]!.id, authorId: owner.id, calledAt: new Date(), outcome },
      });
    }
    const report = await getReport(fx.prisma, mine, { memberId: owner.id });
    expect(report.totals).toMatchObject({ calls: 4, connected: 2, connectRate: 0.5, meetingsBooked: 1 });
    expect(report.pipelineByStage).toEqual([{ label: "NEW", currency: "INR", value: "100.0000" }]);
    expect(report.pipelineByService.map((r) => r.value)).toEqual(["33.3334", "33.3333", "33.3333"]);
    expect(report.lostReasons).toEqual([{ label: "BUDGET", count: 1 }]);
    expect(report.bySource).toEqual([
      { label: "Referral", won: 0, lost: 1 },
      { label: "Website", won: 1, lost: 0 },
    ]);
    // Three leads entered; only the won one reached Proposal Sent and Won.
    expect(report.conversion[0]).toMatchObject({ entered: 3, advanced: 1 });
    expect(report.conversion.at(-1)).toMatchObject({ entered: 1, advanced: 1, rate: 1 });
    expect(reportCsv(report)).toContain("33.3334");
  });

  it("buckets weeks in the reader's time zone", () => {
    const author = { id: "a", name: "A" };
    // Sunday 20:00 UTC is already Monday in India.
    const calledAt = new Date("2027-01-03T20:00:00Z");
    const run = (timeZone: string) =>
      computeReport({ calls: [{ calledAt, outcome: "NO_ANSWER", author }], clients: [], meetingsScheduled: 0, from: new Date(0), to: new Date("2030-01-01"), timeZone }).weekly[0]!.weekStart;
    expect(run("Asia/Kolkata")).toBe("2027-01-04");
    expect(run("UTC")).toBe("2026-12-28");
  });
});

describe("proposals", () => {
  it("versions without overwriting, is visible to all four and schedules one follow-up", async () => {
    const client = await fx.client(ids[0]!);
    await fx.prisma.client.update({ where: { id: client.id }, data: { nextActionAt: new Date(Date.now() - 1000) } });
    const v1 = await createProposal(fx.prisma, actor(0), { clientId: client.id, scope: "Identity", amount: "125000.5000" });
    const sent = await updateProposal(fx.prisma, actor(1), v1.id, { expectedVersion: 0, status: "SENT" });
    await expect(updateProposal(fx.prisma, actor(1), v1.id, { expectedVersion: sent.version, amount: "1" })).rejects.toMatchObject({ code: "PROPOSAL_LOCKED" });
    await expect(updateProposal(fx.prisma, actor(1), v1.id, { expectedVersion: 0, status: "ACCEPTED" })).rejects.toMatchObject({ code: "STALE_VERSION" });
    const v2 = await createProposal(fx.prisma, actor(2), { clientId: client.id, scope: "Identity v2", amount: "99" });
    expect([v1.number, v2.number]).toEqual([1, 2]);
    await updateProposal(fx.prisma, actor(2), v2.id, { expectedVersion: 0, status: "SENT" });
    for (let i = 0; i < 4; i += 1) {
      const list = await listProposals(fx.prisma, actor(i), client.id);
      expect(list.items.map((p: { amount: string }) => p.amount).sort()).toEqual(["125000.5", "99"]);
    }
    const followUps = await fx.prisma.event.findMany({ where: { clientId: client.id, type: "FOLLOW_UP" } });
    expect(followUps).toHaveLength(1);
    await runScheduler(fx.prisma, { now: new Date(followUps[0]!.startsAt.getTime() - 30 * 60_000) });
    await runScheduler(fx.prisma, { now: new Date(followUps[0]!.startsAt.getTime() - 29 * 60_000) });
    expect(await fx.prisma.notification.count({ where: { recipientId: ids[0]!, dedupeKey: { startsWith: `rem:event:${followUps[0]!.id}` } } })).toBe(1);
  });
});

/** In-memory stand-in for the Google endpoints used by the sync. */
function fakeGoogle() {
  const events = new Map<string, Record<string, unknown>>();
  const state = { revoked: false, clock: 0, inserts: 0 };
  const stamp = () => `2027-01-01T00:00:${String(++state.clock).padStart(2, "0")}Z`;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/token")) {
      if (state.revoked) return json({ error: "invalid_grant" }, 400);
      return json({ access_token: "access", refresh_token: "refresh" });
    }
    if (url.endsWith("/revoke")) return json({});
    const id = url.split("/events/")[1];
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (init?.method === "POST") {
      if (events.has(String(body.id))) return json({}, 409);
      state.inserts += 1;
      events.set(String(body.id), { ...body, updated: stamp() });
      return json(events.get(String(body.id)));
    }
    if (!id || !events.has(id)) return json({}, 404);
    if (init?.method === "DELETE") {
      events.delete(id);
      return new Response(null, { status: 204 });
    }
    if (init?.method === "PATCH") events.set(id, { ...events.get(id), ...body, updated: stamp() });
    return json(events.get(id));
  };
  const config: GoogleConfig = { clientId: "id", clientSecret: "secret", redirectUri: "http://127.0.0.1/cb", key: "k".repeat(32), fetch: fetcher as typeof fetch };
  const edit = (id: string, patch: Record<string, unknown>) => events.set(id, { ...events.get(id), ...patch, updated: stamp() });
  return { config, events, state, edit };
}

describe("Google Calendar sync", () => {
  it("binds consent to the user, syncs both ways without duplicates and handles conflicts and revocation", async () => {
    const google = fakeGoogle();
    const syncer = (await fx.user()).id;
    const me = { userId: syncer };
    const state = await createState(google.config.key, syncer, "calendar");
    await expect(readState(google.config.key, state, ids[1]!)).rejects.toMatchObject({ code: "INVALID_STATE" });
    await completeConsent(fx.prisma, google.config, me, "code", state);
    const stored = await fx.prisma.integrationConnection.findFirstOrThrow({ where: { userId: syncer } });
    expect(stored.secret).not.toContain("refresh");

    const start = new Date(Date.now() + 5 * 86_400_000);
    const event = await createEvent(fx.prisma, me, {
      type: "MEETING", title: `Sync ${randomUUID()}`, attendeeIds: [syncer], startsAt: start, endsAt: new Date(start.getTime() + 3_600_000), confirmConflicts: true,
    });
    const externalId = await externalEventId(event.id, syncer);
    await syncCalendar(fx.prisma, google.config, me);
    await syncCalendar(fx.prisma, google.config, me);
    expect(google.state.inserts).toBe(1);

    google.edit(externalId, { summary: "Renamed in Google" });
    expect(await syncCalendar(fx.prisma, google.config, me)).toMatchObject({ pulled: 1 });
    const renamed = await fx.prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(renamed.title).toBe("Renamed in Google");

    google.edit(externalId, { summary: "Google side" });
    await updateEvent(fx.prisma, me, event.id, { expectedVersion: renamed.version, title: "CRM side" });
    expect(await syncCalendar(fx.prisma, google.config, me)).toMatchObject({ conflicts: 1 });
    expect(await listSyncConflicts(fx.prisma, me)).toHaveLength(1);
    await resolveSyncConflict(fx.prisma, google.config, me, event.id, "crm");
    expect(google.events.get(externalId)).toMatchObject({ summary: "CRM side" });
    expect(await listSyncConflicts(fx.prisma, me)).toHaveLength(0);

    google.state.revoked = true;
    await expect(syncCalendar(fx.prisma, google.config, me)).rejects.toMatchObject({ code: "ACCESS_REVOKED" });
    expect(await fx.prisma.integrationConnection.count({ where: { userId: syncer } })).toBe(0);
    expect(await fx.prisma.eventSync.count({ where: { userId: syncer } })).toBe(0);

    await fx.prisma.integrationConnection.create({
      data: { userId: ids[1]!, provider: "calendar", secret: await encrypt(google.config.key, "r"), scopes: "x" },
    });
    await disconnect(fx.prisma, google.config, actor(1), "calendar");
    expect(await fx.prisma.integrationConnection.count({ where: { userId: ids[1]! } })).toBe(0);
  });
});
