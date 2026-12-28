import { DateTime } from "luxon";
import { CONNECTED_CALL_OUTCOMES } from "@/lib/validation/calls/constants";
import { serializeCsv } from "@/lib/csv";
import { actorTimeZone, visibleClient, WorkError, type Actor, type WorkDb } from "./common";

/** Shown in the UI and included in exports. */
export const REPORT_DEFINITIONS = {
  calls: "Call notes not in Trash whose call time falls in the range, for clients not in Trash.",
  connectRate: "Connected outcomes (Call back, Interested, Meeting booked, Not interested) divided by all calls. Blank when there are no calls.",
  meetingsBooked: "Calls with outcome Meeting booked. Meetings scheduled counts calendar meetings created in the range.",
  conversion: "Leads created in the range, using recorded stage history. A lead that reached a later stage counts as having passed the earlier ones.",
  daysToClose: "Days from lead creation to its first Won transition, for wins in the range. Reopened deals are excluded.",
  pipelineValue: "Estimated value of leads that are currently open (not Won or Lost), per currency. No currency conversion.",
  serviceValue: "Each lead's value is split equally across its services, so service totals add up to the stage total.",
  outcomes: "Leads currently Won or Lost whose transition to that stage happened in the range.",
};

const FUNNEL = ["NEW", "CONTACTED", "INTERESTED", "DISCOVERY_SCHEDULED", "PROPOSAL_SENT", "NEGOTIATION", "WON"];
const SCALE = BigInt(10_000);

export function toUnits(value: string): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole!) * SCALE + BigInt(fraction.padEnd(4, "0").slice(0, 4));
}
export const fromUnits = (units: bigint): string => `${units / SCALE}.${String(units % SCALE).padStart(4, "0")}`;

export const ratio = (numerator: number, denominator: number): number | null =>
  denominator === 0 ? null : numerator / denominator;

type ReportCall = { calledAt: Date; outcome: string; author: { id: string; name: string } };
type ReportClient = {
  id: string; stage: string; source: string | null; lostReason: string | null; createdAt: Date;
  estimatedValue: unknown; currency: string;
  clientServices: { service: { name: string } }[];
  stageHistory: { toStage: string; changedAt: Date }[];
};

export function computeReport(input: {
  calls: ReportCall[];
  clients: ReportClient[];
  meetingsScheduled: number;
  from: Date;
  to: Date;
  timeZone: string;
}) {
  const { calls, clients, from, to, timeZone } = input;
  const inRange = (date: Date) => date >= from && date < to;
  const connected = new Set<string>(CONNECTED_CALL_OUTCOMES);
  const tally = (rows: ReportCall[]) => {
    const hits = rows.filter((c) => connected.has(c.outcome)).length;
    return {
      calls: rows.length,
      connected: hits,
      connectRate: ratio(hits, rows.length),
      meetingsBooked: rows.filter((c) => c.outcome === "MEETING_BOOKED").length,
    };
  };
  const inCalls = calls.filter((c) => inRange(c.calledAt));
  const weekOf = (date: Date) => DateTime.fromJSDate(date, { zone: timeZone }).startOf("week").toISODate()!;
  const weekly = [...Map.groupBy(inCalls, (c) => weekOf(c.calledAt))]
    .map(([weekStart, rows]) => ({ weekStart, ...tally(rows) }))
    .sort((a, b) => a.weekStart.localeCompare(b.weekStart));
  const byMember = [...Map.groupBy(inCalls, (c) => c.author.id)]
    .map(([, rows]) => ({ name: rows[0]!.author.name, ...tally(rows) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const reached = clients
    .filter((c) => inRange(c.createdAt))
    .map((c) => Math.max(0, ...c.stageHistory.map((h) => FUNNEL.indexOf(h.toStage))));
  const conversion = FUNNEL.slice(0, -1).map((stage, index) => {
    const entered = reached.filter((r) => r >= index).length;
    const advanced = reached.filter((r) => r >= index + 1).length;
    return { from: stage, to: FUNNEL[index + 1]!, entered, advanced, rate: ratio(advanced, entered) };
  });

  const firstTransition = (client: ReportClient, stage: string) =>
    client.stageHistory.filter((h) => h.toStage === stage).map((h) => h.changedAt).sort((a, b) => a.getTime() - b.getTime())[0];
  const closed = (stage: "WON" | "LOST") =>
    clients.filter((c) => {
      const at = c.stage === stage ? firstTransition(c, stage) : undefined;
      return at !== undefined && inRange(at);
    });
  const won = closed("WON");
  const lost = closed("LOST");
  const days = won.map((c) => (firstTransition(c, "WON")!.getTime() - c.createdAt.getTime()) / 86_400_000);

  const byStage = new Map<string, bigint>();
  const byService = new Map<string, bigint>();
  const add = (map: Map<string, bigint>, key: string, value: bigint) => map.set(key, (map.get(key) ?? BigInt(0)) + value);
  for (const client of clients) {
    if (client.stage === "WON" || client.stage === "LOST" || client.estimatedValue === null) continue;
    const value = toUnits(String(client.estimatedValue));
    add(byStage, `${client.stage}|${client.currency}`, value);
    const names = client.clientServices.map((s) => s.service.name).sort();
    if (names.length === 0) names.push("No service selected");
    const share = value / BigInt(names.length);
    // The indivisible remainder goes to the first service so totals reconcile exactly.
    names.forEach((name, i) =>
      add(byService, `${name}|${client.currency}`, i === 0 ? value - share * BigInt(names.length - 1) : share),
    );
  }
  const money = (map: Map<string, bigint>) =>
    [...map].map(([key, value]) => {
      const [label, currency] = key.split("|") as [string, string];
      return { label, currency, value: fromUnits(value) };
    }).sort((a, b) => a.label.localeCompare(b.label) || a.currency.localeCompare(b.currency));

  const count = (rows: ReportClient[], key: (c: ReportClient) => string) =>
    [...Map.groupBy(rows, key)].map(([label, list]) => ({ label, count: list.length })).sort((a, b) => a.label.localeCompare(b.label));
  const sources = count([...won, ...lost], (c) => c.source?.trim() || "Unknown").map(({ label }) => ({
    label,
    won: won.filter((c) => (c.source?.trim() || "Unknown") === label).length,
    lost: lost.filter((c) => (c.source?.trim() || "Unknown") === label).length,
  }));

  return {
    totals: { ...tally(inCalls), meetingsScheduled: input.meetingsScheduled, won: won.length, lost: lost.length },
    averageDaysToClose: days.length ? days.reduce((sum, d) => sum + d, 0) / days.length : null,
    weekly,
    byMember,
    conversion,
    pipelineByStage: money(byStage),
    pipelineByService: money(byService),
    bySource: sources,
    lostReasons: count(lost, (c) => c.lostReason ?? "Unknown"),
  };
}

export async function getReport(
  db: WorkDb,
  actor: Actor,
  filters: { from?: string; to?: string; memberId?: string },
  now = new Date(),
) {
  const timeZone = await actorTimeZone(db, actor.userId);
  const today = DateTime.fromJSDate(now, { zone: timeZone }).startOf("day");
  // Both bounds are calendar dates in the reader's zone; "to" is inclusive.
  const start = filters.from ? DateTime.fromISO(filters.from, { zone: timeZone }) : today.minus({ weeks: 8 }).startOf("week");
  const end = (filters.to ? DateTime.fromISO(filters.to, { zone: timeZone }) : today).plus({ days: 1 });
  if (!start.isValid || !end.isValid || end <= start) throw new WorkError(400, "INVALID_RANGE", "Choose a valid date range.");
  const from = start.toJSDate();
  const to = end.toJSDate();
  const member = filters.memberId;
  const [calls, clients, meetingsScheduled] = await Promise.all([
    db.callLog.findMany({
      where: { deletedAt: null, client: { deletedAt: null }, calledAt: { gte: from, lt: to }, ...(member ? { authorId: member } : {}) },
      select: { calledAt: true, outcome: true, author: { select: { id: true, name: true } } },
    }),
    db.client.findMany({
      where: { deletedAt: null, ...(member ? { ownerId: member } : {}) },
      select: {
        id: true, stage: true, source: true, lostReason: true, createdAt: true, estimatedValue: true, currency: true,
        clientServices: { select: { service: { select: { name: true } } } },
        stageHistory: { select: { toStage: true, changedAt: true } },
      },
    }),
    db.event.count({
      where: { type: "MEETING", deletedAt: null, AND: [visibleClient], createdAt: { gte: from, lt: to }, ...(member ? { createdById: member } : {}) },
    }),
  ]);
  return {
    range: { from: start.toISODate()!, to: end.minus({ days: 1 }).toISODate()! },
    timeZone,
    definitions: REPORT_DEFINITIONS,
    ...computeReport({ calls, clients, meetingsScheduled, from, to, timeZone }),
  };
}

export type Report = Awaited<ReturnType<typeof getReport>>;

export function reportCsv(report: Report): string {
  const percent = (value: number | null) => (value === null ? "" : (value * 100).toFixed(1));
  const rows: Array<Array<string | number>> = [
    ["Report", `${report.range.from} to ${report.range.to}`, report.timeZone],
    [],
    ["Member", "Calls", "Connected", "Connect rate %", "Meetings booked"],
    ...report.byMember.map((r) => [r.name, r.calls, r.connected, percent(r.connectRate), r.meetingsBooked]),
    [],
    ["Week starting", "Calls", "Connected", "Connect rate %", "Meetings booked"],
    ...report.weekly.map((r) => [r.weekStart, r.calls, r.connected, percent(r.connectRate), r.meetingsBooked]),
    [],
    ["From stage", "To stage", "Entered", "Advanced", "Conversion %"],
    ...report.conversion.map((r) => [r.from, r.to, r.entered, r.advanced, percent(r.rate)]),
    [],
    ["Open pipeline by stage", "Currency", "Value"],
    ...report.pipelineByStage.map((r) => [r.label, r.currency, r.value]),
    [],
    ["Open pipeline by service", "Currency", "Value"],
    ...report.pipelineByService.map((r) => [r.label, r.currency, r.value]),
    [],
    ["Lead source", "Won", "Lost"],
    ...report.bySource.map((r) => [r.label, r.won, r.lost]),
    [],
    ["Lost reason", "Count"],
    ...report.lostReasons.map((r) => [r.label, r.count]),
    [],
    ["Definition", "Meaning"],
    ...Object.entries(report.definitions),
  ];
  return serializeCsv(rows);
}
