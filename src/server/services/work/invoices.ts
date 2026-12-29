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

export async function getInvoice(db: WorkDb, id: string) {
  const invoice = await db.invoice.findFirst({
    where: { id, client: { deletedAt: null } },
    include: {
      client: {
        select: {
          id: true,
          brandName: true,
          clientCode: true,
          primaryContact: { select: { id: true, name: true, email: true, phone: true } },
          contacts: { where: { deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1, select: { id: true, name: true, email: true, phone: true } },
        },
      },
      project: { select: { id: true, name: true } },
    },
  });
  if (!invoice) throw notFound("Invoice");
  const contact = invoice.client.primaryContact ?? invoice.client.contacts[0] ?? null;
  return {
    ...invoice,
    amount: invoice.amount.toString(),
    recipient: contact ? { name: contact.name, email: contact.email, phone: contact.phone } : null,
  };
}

function pdfEscape(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

export function renderInvoicePdf(invoice: Awaited<ReturnType<typeof getInvoice>>, studioName: string): Uint8Array {
  const money = `${invoice.currency} ${Number(invoice.amount).toLocaleString("en-IN")}`;
  const lines: Array<[number, string]> = [
    [20, studioName],
    [14, `Invoice ${invoice.number}`],
    [11, `Bill to: ${invoice.client.brandName}`],
    ...(invoice.recipient ? [[11, `${invoice.recipient.name}${invoice.recipient.email ? ` <${invoice.recipient.email}>` : ""}`] as [number, string]] : []),
    ...(invoice.project ? [[11, `Project: ${invoice.project.name}`] as [number, string]] : []),
    [11, `Issued: ${invoice.issuedOn ? invoice.issuedOn.toISOString().slice(0, 10) : "—"}`],
    [11, `Due: ${invoice.dueOn ? invoice.dueOn.toISOString().slice(0, 10) : "—"}`],
    [11, `Paid: ${invoice.paidOn ? invoice.paidOn.toISOString().slice(0, 10) : "—"}`],
    [11, `Status: ${invoice.status}`],
    [18, `Amount: ${money}`],
    ...(invoice.note ? [[11, `Note: ${invoice.note}`] as [number, string]] : []),
  ];
  let y = 800;
  let content = "";
  for (const [size, text] of lines) {
    content += `BT /F1 ${size} Tf 48 ${y} Td (${pdfEscape(text.slice(0, 95))}) Tj ET\n`;
    y -= size + 14;
  }
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content, "ascii")} >>\nstream\n${content}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export async function sendInvoiceEmail(
  db: WorkDb,
  actor: Actor,
  id: string,
  input: { to: string; subject: string; message: string; confirm: boolean },
  studioName: string,
) {
  if (input.confirm !== true) {
    throw new WorkError(400, "CONFIRMATION_REQUIRED", "Confirm the recipient and preview before sending.");
  }
  const to = input.to.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw new WorkError(400, "INVALID_EMAIL", "Enter a valid recipient email address.");
  }
  const invoice = await getInvoice(db, id);
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    throw new WorkError(503, "EMAIL_NOT_CONFIGURED", "Email delivery is not configured on this server.");
  }
  const money = `${invoice.currency} ${Number(invoice.amount).toLocaleString("en-IN")}`;
  const text = `${input.message.trim()}\n\nInvoice ${invoice.number}\nTo: ${invoice.client.brandName}\nAmount: ${money}\nDue: ${invoice.dueOn ? invoice.dueOn.toISOString().slice(0, 10) : "—"}\nStatus: ${invoice.status}\n\n${studioName}`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `invoice-email:${invoice.id}:${invoice.version}:${to}` },
    body: JSON.stringify({ from, to: [to], subject: input.subject.trim(), text }),
  });
  if (!response.ok) throw new WorkError(502, "PROVIDER_ERROR", `Email provider returned ${response.status}.`);
  await audit(db, actor.userId, "Invoice", invoice.id, "invoice.email_sent", { to, version: invoice.version });
  return { sent: true, invoiceId: invoice.id, to };
}
