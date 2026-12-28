import type { z } from "zod";
import type { invoiceCreateSchema, invoiceUpdateSchema } from "@/lib/validation/extras";
import { assertVisibleClient, audit, notFound, stale, WorkError, type Actor, type WorkDb } from "./common";

type Row = { status: string; dueOn: Date | null; currency: string; amount: { toString(): string } };

const duplicate = (error: unknown) =>
  (error as { code?: string }).code === "P2002"
    ? new WorkError(409, "DUPLICATE_NUMBER", "That invoice number is already used.")
    : error;

export async function listInvoices(db: WorkDb, filters: { clientId?: string } = {}, now = new Date()) {
  const rows = await db.invoice.findMany({
    where: { client: { deletedAt: null }, ...(filters.clientId ? { clientId: filters.clientId } : {}) },
    include: { client: { select: { id: true, brandName: true } }, project: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 500,
  });
  const today = now.toISOString().slice(0, 10);
  const items = rows.map((row: Row) => ({
    ...row,
    amount: row.amount.toString(),
    overdue: row.status === "SENT" && !!row.dueOn && row.dueOn.toISOString().slice(0, 10) < today,
  }));
  // Summed in ten-thousandths so decimal amounts never pass through floating point.
  const units = new Map<string, bigint>();
  for (const row of items as Row[]) {
    if (row.status !== "SENT") continue;
    const [whole, fraction = ""] = row.amount.toString().split(".");
    units.set(row.currency, (units.get(row.currency) ?? BigInt(0)) + BigInt(whole + fraction.padEnd(4, "0")));
  }
  const outstanding = [...units].map(([currency, value]) => {
    const text = value.toString().padStart(5, "0");
    return { currency, amount: `${text.slice(0, -4)}.${text.slice(-4)}` };
  });
  return { items, outstanding };
}

export async function createInvoice(db: WorkDb, actor: Actor, input: z.infer<typeof invoiceCreateSchema>) {
  await assertVisibleClient(db, input.clientId);
  if (input.projectId && !(await db.project.findFirst({ where: { id: input.projectId, clientId: input.clientId, deletedAt: null } }))) {
    throw new WorkError(400, "INVALID_PROJECT", "Choose a project of this client.");
  }
  try {
    const invoice = await db.invoice.create({ data: { ...input, createdById: actor.userId } });
    await audit(db, actor.userId, "Invoice", invoice.id, "invoice.created", { clientId: input.clientId });
    return invoice;
  } catch (error) {
    throw duplicate(error);
  }
}

export async function updateInvoice(db: WorkDb, actor: Actor, id: string, input: z.infer<typeof invoiceUpdateSchema>) {
  const { expectedVersion, ...data } = input;
  const current = await db.invoice.findFirst({ where: { id, client: { deletedAt: null } } });
  if (!current) throw notFound("Invoice");
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  if (data.status === "SENT" && !current.issuedOn && data.issuedOn === undefined) data.issuedOn = today;
  if (data.status === "PAID" && !current.paidOn && data.paidOn === undefined) data.paidOn = today;
  if (data.status && data.status !== "PAID" && data.paidOn === undefined) data.paidOn = null;
  try {
    const result = await db.invoice.updateMany({
      where: { id, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    if (result.count !== 1) throw stale();
  } catch (error) {
    throw duplicate(error);
  }
  await audit(db, actor.userId, "Invoice", id, "invoice.updated", { fields: Object.keys(data) });
  return db.invoice.findUnique({ where: { id } });
}
