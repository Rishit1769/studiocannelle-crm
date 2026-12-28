import { serializeCsv } from "@/lib/csv";
import { audit, visibleClient, WorkError, type Actor, type WorkDb } from "./common";

const stamp = (date: Date | null) => date?.toISOString() ?? "";

export const EXPORT_KINDS = ["tasks", "proposals", "calls", "events", "projects"] as const;

/** CSV exports with spreadsheet formulas neutralised. Times are UTC (ISO 8601). */
export async function exportCsv(db: WorkDb, actor: Actor, kind: string): Promise<string> {
  let rows: Array<Array<string | number | null>>;
  if (kind === "tasks") {
    const data = await db.task.findMany({
      where: { deletedAt: null, AND: [visibleClient] },
      include: { column: true, client: true, assignee: true },
      orderBy: { createdAt: "asc" },
      take: 10_000,
    });
    rows = [["Title", "Column", "Priority", "Assignee", "Client", "Due (UTC)", "Created (UTC)"],
      ...data.map((t: any) => [t.title, t.column.name, t.priority, t.assignee?.name ?? "", t.client?.brandName ?? "", stamp(t.dueAt), stamp(t.createdAt)])]; // eslint-disable-line @typescript-eslint/no-explicit-any
  } else if (kind === "proposals") {
    const data = await db.proposal.findMany({ where: { deletedAt: null, client: { deletedAt: null } }, include: { client: true }, take: 10_000 });
    rows = [["Client", "Version", "Status", "Amount", "Currency", "Sent (UTC)", "Valid until (UTC)"],
      ...data.map((p: any) => [p.client.brandName, p.number, p.status, String(p.amount), p.currency, stamp(p.sentAt), stamp(p.validUntil)])]; // eslint-disable-line @typescript-eslint/no-explicit-any
  } else if (kind === "calls") {
    const data = await db.callLog.findMany({
      where: { deletedAt: null, client: { deletedAt: null } },
      include: { client: true, contact: true, author: true },
      orderBy: { calledAt: "asc" },
      take: 10_000,
    });
    rows = [["Called (UTC)", "Client", "Contact", "By", "Outcome", "Discussion", "Next action"],
      ...data.map((c: any) => [stamp(c.calledAt), c.client.brandName, c.contact.name, c.author.name, c.outcome, c.discussion, c.nextAction])]; // eslint-disable-line @typescript-eslint/no-explicit-any
  } else if (kind === "events") {
    const data = await db.event.findMany({ where: { deletedAt: null, AND: [visibleClient] }, include: { client: true }, orderBy: { startsAt: "asc" }, take: 10_000 });
    rows = [["Title", "Type", "Client", "Starts (UTC)", "Ends (UTC)", "Location"],
      ...data.map((e: any) => [e.title, e.type, e.client?.brandName ?? "", stamp(e.startsAt), stamp(e.endsAt), e.location])]; // eslint-disable-line @typescript-eslint/no-explicit-any
  } else if (kind === "projects") {
    const data = await db.project.findMany({ where: { deletedAt: null, client: { deletedAt: null } }, include: { client: true, owner: true }, take: 10_000 });
    rows = [["Project", "Client", "Owner", "Status", "Deadline (UTC)"],
      ...data.map((p: any) => [p.name, p.client.brandName, p.owner.name, p.status, stamp(p.deadline)])]; // eslint-disable-line @typescript-eslint/no-explicit-any
  } else {
    throw new WorkError(404, "NOT_FOUND", "Unknown export.");
  }
  await audit(db, actor.userId, "Export", kind, "export.created", { rows: rows.length - 1 });
  return serializeCsv(rows);
}
