import { z } from "zod";
import {
  CLIENT_SORTS,
  CLIENT_STAGES,
  CLIENT_VIEWS,
  DEFAULT_PAGE_SIZE,
  LOST_REASONS,
  MAX_PAGE_SIZE,
  PRIORITIES,
  SERVICE_KEYS,
} from "./constants";
import { isLikelyEmail, isLikelyPhone } from "./normalize";

function nullableTrimmed(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => (value === null || value.length === 0 ? null : value));
}

const emailSchema = z
  .string()
  .trim()
  .max(320)
  .nullable()
  .transform((value) => {
    if (value === null) return null;
    const normalized = value.toLowerCase();
    return normalized.length === 0 ? null : normalized;
  })
  .refine((value) => value === null || isLikelyEmail(value), "Enter a valid email address.");

const phoneSchema = z
  .string()
  .trim()
  .max(40)
  .nullable()
  .transform((value) => (value === null || value.length === 0 ? null : value))
  .refine((value) => value === null || isLikelyPhone(value), "Enter a valid phone number.");

const decimalStringSchema = z
  .string()
  .trim()
  .nullable()
  .transform((value) => (value === null || value.length === 0 ? null : value))
  .refine(
    (value) => value === null || /^\d{1,15}(\.\d{1,4})?$/.test(value),
    "Estimated value must be a non-negative decimal string with up to 4 decimal places.",
  );

function parseIsoDateString(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

const isoDateStringSchema = z
  .string()
  .trim()
  .refine((value) => parseIsoDateString(value) !== null, "Enter a valid ISO-8601 UTC date-time.")
  .transform((value) => parseIsoDateString(value) as Date);

const socialLinksSchema = z
  .union([
    z.record(z.string().max(64), z.string().trim().max(2000)),
    z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(120),
            url: z.string().trim().min(1).max(2000),
          })
          .strict(),
      )
      .max(20),
  ])
  .refine(
    (value) => Array.isArray(value) || Object.keys(value).length <= 20,
    "Provide at most 20 social links.",
  );

const maxLengthObject = (value: Record<string, string>, ctx: z.RefinementCtx) => {
  if (Object.keys(value).length > 20) {
    ctx.addIssue({ code: "custom", message: "Provide at most 20 social links." });
  }
};

const serviceSelectionSchema = z
  .object({
    key: z.enum(SERVICE_KEYS),
    otherDetail: nullableTrimmed(1000).optional(),
  })
  .strict();

export const contactCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    title: nullableTrimmed(120).optional(),
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    isPrimary: z.boolean().optional(),
    confirmDuplicate: z.boolean().optional(),
  })
  .strict();
export type ContactCreateInput = z.infer<typeof contactCreateSchema>;

export const contactUpdateSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    name: z.string().trim().min(1).max(200).optional(),
    title: nullableTrimmed(120).optional(),
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    isPrimary: z.boolean().optional(),
    confirmDuplicate: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const editable = ["name", "title", "phone", "email", "isPrimary"] as const;
    if (!editable.some((key) => value[key] !== undefined)) {
      ctx.addIssue({ code: "custom", message: "Provide at least one contact field to update." });
    }
  });
export type ContactUpdateInput = z.infer<typeof contactUpdateSchema>;

export const contactDeleteSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
  })
  .strict();
export type ContactDeleteInput = z.infer<typeof contactDeleteSchema>;

export const createClientSchema = z
  .object({
    brandName: z.string().trim().min(1).max(200),
    website: nullableTrimmed(500).optional(),
    socialLinks: socialLinksSchema.optional(),
    industry: nullableTrimmed(120).optional(),
    city: nullableTrimmed(120).optional(),
    source: nullableTrimmed(120).optional(),
    stage: z.enum(CLIENT_STAGES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    ownerId: z.string().trim().min(1).max(191).optional(),
    estimatedValue: decimalStringSchema.optional(),
    currency: z
      .string()
      .trim()
      .transform((value) => value.toUpperCase())
      .refine((value) => /^[A-Z]{3}$/.test(value), "Currency must be a 3-letter code.")
      .optional(),
    expectedCloseMonth: z
      .string()
      .trim()
      .nullable()
      .transform((value) => (value === null || value.length === 0 ? null : value))
      .refine(
        (value) => value === null || /^\d{4}-(0[1-9]|1[0-2])$/.test(value),
        "Expected close month must use YYYY-MM.",
      )
      .optional(),
    nextAction: nullableTrimmed(2000).optional(),
    nextActionAt: isoDateStringSchema.nullable().optional(),
    lostReason: z.enum(LOST_REASONS).nullable().optional(),
    lostReasonDetail: nullableTrimmed(2000).optional(),
    doNotContact: z.boolean().optional(),
    doNotContactReason: nullableTrimmed(1000).optional(),
    doNotContactConfirmed: z.boolean().optional(),
    contacts: z.array(contactCreateSchema).max(50).optional(),
    services: z.array(serviceSelectionSchema).max(20).optional(),
    confirmDuplicate: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.socialLinks && !Array.isArray(value.socialLinks)) {
      maxLengthObject(value.socialLinks, ctx);
    }
  });
export type CreateClientInput = z.infer<typeof createClientSchema>;

const editableClientKeys = [
  "brandName",
  "website",
  "socialLinks",
  "industry",
  "city",
  "source",
  "stage",
  "priority",
  "ownerId",
  "estimatedValue",
  "currency",
  "expectedCloseMonth",
  "nextAction",
  "nextActionAt",
  "lostReason",
  "lostReasonDetail",
  "doNotContact",
  "doNotContactReason",
  "services",
] as const;

export const updateClientSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    brandName: z.string().trim().min(1).max(200).optional(),
    website: nullableTrimmed(500).optional(),
    socialLinks: socialLinksSchema.optional(),
    industry: nullableTrimmed(120).optional(),
    city: nullableTrimmed(120).optional(),
    source: nullableTrimmed(120).optional(),
    stage: z.enum(CLIENT_STAGES).optional(),
    stageReason: nullableTrimmed(500).optional(),
    priority: z.enum(PRIORITIES).optional(),
    ownerId: z.string().trim().min(1).max(191).optional(),
    estimatedValue: decimalStringSchema.optional(),
    currency: z
      .string()
      .trim()
      .transform((value) => value.toUpperCase())
      .refine((value) => /^[A-Z]{3}$/.test(value), "Currency must be a 3-letter code.")
      .optional(),
    expectedCloseMonth: z
      .string()
      .trim()
      .nullable()
      .transform((value) => (value === null || value.length === 0 ? null : value))
      .refine(
        (value) => value === null || /^\d{4}-(0[1-9]|1[0-2])$/.test(value),
        "Expected close month must use YYYY-MM.",
      )
      .optional(),
    nextAction: nullableTrimmed(2000).optional(),
    nextActionAt: isoDateStringSchema.nullable().optional(),
    lostReason: z.enum(LOST_REASONS).nullable().optional(),
    lostReasonDetail: nullableTrimmed(2000).optional(),
    doNotContact: z.boolean().optional(),
    doNotContactReason: nullableTrimmed(1000).optional(),
    doNotContactConfirmed: z.boolean().optional(),
    services: z.array(serviceSelectionSchema).max(20).optional(),
    confirmDuplicate: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!editableClientKeys.some((key) => value[key] !== undefined)) {
      ctx.addIssue({ code: "custom", message: "Provide at least one client field to update." });
    }
    if (value.stageReason && !value.stage) {
      ctx.addIssue({ code: "custom", path: ["stageReason"], message: "Stage reason requires a stage." });
    }
    if (value.socialLinks && !Array.isArray(value.socialLinks)) {
      maxLengthObject(value.socialLinks, ctx);
    }
  });
export type UpdateClientInput = z.infer<typeof updateClientSchema>;

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

export const listClientsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
    search: z.preprocess(emptyToUndefined, z.string().trim().max(100).optional()),
    stage: z.preprocess(emptyToUndefined, z.enum(CLIENT_STAGES).optional()),
    ownerId: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(191).optional()),
    priority: z.preprocess(emptyToUndefined, z.enum(PRIORITIES).optional()),
    view: z.preprocess(emptyToUndefined, z.enum(CLIENT_VIEWS).default("all")),
    sort: z.preprocess(emptyToUndefined, z.enum(CLIENT_SORTS).default("createdAt")),
    order: z.preprocess(emptyToUndefined, z.enum(["asc", "desc"]).default("desc")),
    nextActionFrom: z.preprocess(emptyToUndefined, isoDateStringSchema.optional()),
    nextActionTo: z.preprocess(emptyToUndefined, isoDateStringSchema.optional()),
    createdFrom: z.preprocess(emptyToUndefined, isoDateStringSchema.optional()),
    createdTo: z.preprocess(emptyToUndefined, isoDateStringSchema.optional()),
  })
  .strict();
export type ListClientsQuery = z.infer<typeof listClientsQuerySchema>;
