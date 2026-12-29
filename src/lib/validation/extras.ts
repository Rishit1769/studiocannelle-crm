import { z } from "zod";

export const INVOICE_STATUSES = ["DRAFT", "SENT", "PAID", "VOID"] as const;
export const DELIVERY_STATUSES = ["NOT_STARTED", "IN_PROGRESS", "IN_REVIEW", "DELIVERED"] as const;

const day = z.iso.date().transform((value) => new Date(`${value}T00:00:00Z`));
const id = z.string().trim().min(1).max(191);

export const timeEntrySchema = z.strictObject({
  workDate: day,
  minutes: z.number().int().min(1).max(24 * 60),
  note: z.string().trim().max(500).default(""),
  userId: id.optional(),
});

const invoiceFields = {
  number: z.string().trim().min(1).max(40),
  amount: z.string().trim().regex(/^\d{1,15}(\.\d{1,4})?$/, "Amount must be a number with up to 4 decimals."),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Currency must be a 3-letter code."),
  status: z.enum(INVOICE_STATUSES),
  issuedOn: day.nullable(),
  dueOn: day.nullable(),
  paidOn: day.nullable(),
  // Only web links, so a stored value can never run script when clicked.
  externalUrl: z.url({ protocol: /^https?$/ }).max(500).nullable(),
  note: z.string().trim().max(1000),
};

export const invoiceCreateSchema = z.strictObject({
  clientId: id,
  projectId: id.nullable().default(null),
  number: invoiceFields.number,
  amount: invoiceFields.amount,
  currency: invoiceFields.currency.default("INR"),
  dueOn: invoiceFields.dueOn.default(null),
  externalUrl: invoiceFields.externalUrl.default(null),
  note: invoiceFields.note.default(""),
});

export const invoiceUpdateSchema = z
  .strictObject({ expectedVersion: z.number().int().min(0), ...invoiceFields })
  .partial()
  .required({ expectedVersion: true });

export const portalLinkSchema = z.strictObject({
  label: z.string().trim().min(1).max(120),
  days: z.number().int().min(1).max(180).default(30),
});


export const invoiceEmailSchema = z.strictObject({
  to: z.string().trim().email("Enter a valid recipient email.").max(320),
  subject: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(5000),
  confirm: z.literal(true),
});
