import { z } from "zod";
import {
  CLIENT_SORTS,
  CLIENT_STAGES,
  CLIENT_TABLE_COLUMNS,
  CLIENT_VIEWS,
  DEFAULT_PAGE_SIZE,
  LOST_REASONS,
  MAX_PAGE_SIZE,
  MAX_EXPORT_SELECTED_IDS,
  MAX_SAVED_VIEW_COLUMNS,
  MAX_SAVED_VIEW_NAME_LENGTH,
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

const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if ([4, 6, 9, 11].includes(month)) return 30;
  return 31;
}

function parseIsoDateString(value: string): Date | null {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const millisecond = match[7] === undefined ? 0 : Number(match[7].padEnd(3, "0"));
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  if (second < 0 || second > 59) return null;
  if (match[9] !== undefined) {
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 23 || offsetMinute > 59) return null;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
  if (match[8] && match[8] !== "Z") {
    const sign = match[9] === "-" ? -1 : 1;
    const offsetMs = (Number(match[10]) * 60 + Number(match[11])) * 60_000 * sign;
    return new Date(parsed.getTime() - offsetMs);
  }
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

export function isValidIsoDateString(value: string): boolean {
  return parseIsoDateString(value) !== null;
}

export const isoDateStringSchema = z
  .string()
  .trim()
  .refine((value) => parseIsoDateString(value) !== null, "Enter a valid ISO-8601 UTC date-time.")
  .transform((value) => parseIsoDateString(value) as Date);

const isoDateStringForStorageSchema = z
  .string()
  .trim()
  .refine((value) => parseIsoDateString(value) !== null, "Enter a valid ISO-8601 UTC date-time.")
  .transform((value) => (parseIsoDateString(value) as Date).toISOString());

export function isHttpUrl(value: string): boolean {
  if (!value || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.length > 0;
  } catch {
    return false;
  }
}

const websiteSchema = nullableTrimmed(500).refine(
  (value) => value === null || isHttpUrl(value),
  "Website must be an http(s) URL.",
);

const socialUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((value) => isHttpUrl(value), "Social links must be http(s) URLs.");

const socialLinksSchema = z
  .union([
    z.record(z.string().max(64), socialUrlSchema),
    z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(120),
            url: socialUrlSchema,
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
    website: websiteSchema.optional(),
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
    website: websiteSchema.optional(),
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

const savedViewFiltersSchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    stage: z.enum(CLIENT_STAGES).optional(),
    ownerId: z.string().trim().min(1).max(191).optional(),
    priority: z.enum(PRIORITIES).optional(),
    view: z.enum(CLIENT_VIEWS).optional(),
    nextActionFrom: isoDateStringForStorageSchema.optional(),
    nextActionTo: isoDateStringForStorageSchema.optional(),
    createdFrom: isoDateStringForStorageSchema.optional(),
    createdTo: isoDateStringForStorageSchema.optional(),
  })
  .strict();

const savedViewColumnsSchema = z
  .array(
    z
      .object({
        key: z.enum(CLIENT_TABLE_COLUMNS),
        visible: z.boolean(),
      })
      .strict(),
  )
  .min(1)
  .max(MAX_SAVED_VIEW_COLUMNS)
  .superRefine((columns, ctx) => {
    const seen = new Set<string>();
    for (const column of columns) {
      if (seen.has(column.key)) {
        ctx.addIssue({ code: "custom", message: "Each column may appear only once." });
        return;
      }
      seen.add(column.key);
    }
  });

const savedViewSortSchema = z
  .object({
    by: z.enum(CLIENT_SORTS),
    order: z.enum(["asc", "desc"]),
  })
  .strict();

const savedViewNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_SAVED_VIEW_NAME_LENGTH);

export const createSavedViewSchema = z
  .object({
    name: savedViewNameSchema,
    filters: savedViewFiltersSchema,
    columns: savedViewColumnsSchema,
    sort: savedViewSortSchema,
  })
  .strict();
export type CreateSavedViewInput = z.infer<typeof createSavedViewSchema>;

const editableSavedViewKeys = ["name", "filters", "columns", "sort"] as const;

export const updateSavedViewSchema = z
  .object({
    expectedUpdatedAt: isoDateStringSchema,
    name: savedViewNameSchema.optional(),
    filters: savedViewFiltersSchema.optional(),
    columns: savedViewColumnsSchema.optional(),
    sort: savedViewSortSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!editableSavedViewKeys.some((key) => value[key] !== undefined)) {
      ctx.addIssue({ code: "custom", message: "Provide at least one saved view field to update." });
    }
  });
export type UpdateSavedViewInput = z.infer<typeof updateSavedViewSchema>;

export const deleteSavedViewSchema = z
  .object({
    expectedUpdatedAt: isoDateStringSchema,
  })
  .strict();
export type DeleteSavedViewInput = z.infer<typeof deleteSavedViewSchema>;

export const exportClientsQuerySchema = z
  .object({
    scope: z.preprocess(
      emptyToUndefined,
      z.enum(["filtered", "workspace", "selected"]).default("filtered"),
    ),
    ids: z.preprocess(
      emptyToUndefined,
      z.string().trim().max(6000).optional(),
    ),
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
  .strict()
  .superRefine((value, ctx) => {
    if (value.scope !== "selected") return;
    if (!value.ids) {
      ctx.addIssue({ code: "custom", path: ["ids"], message: "Selected export requires ids." });
      return;
    }
    const ids = value.ids
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    if (ids.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["ids"],
        message: "Selected export requires at least one client id.",
      });
      return;
    }
    if (ids.length > MAX_EXPORT_SELECTED_IDS) {
      ctx.addIssue({
        code: "custom",
        path: ["ids"],
        message: `Select at most ${MAX_EXPORT_SELECTED_IDS} clients to export.`,
      });
    }
    if (ids.some((id) => id.length > 191)) {
      ctx.addIssue({ code: "custom", path: ["ids"], message: "Invalid client id." });
    }
  });
export type ExportClientsQuery = z.infer<typeof exportClientsQuerySchema>;

const MAX_IMPORT_CSV_CHARS = 1_000_000;

export const importPreviewSchema = z
  .object({
    csv: z.string().min(1).max(MAX_IMPORT_CSV_CHARS),
    sourceName: z.string().trim().min(1).max(200).optional(),
    mapping: z
      .record(z.string().trim().min(1).max(200), z.string().trim().max(64).nullable())
      .optional(),
    defaultNextActionAt: z.iso.date().optional(),
  })
  .strict();
export type ImportPreviewInput = z.infer<typeof importPreviewSchema>;

export const importCommitSchema = z
  .object({
    batchId: z.string().trim().min(1).max(191),
    csv: z.string().min(1).max(MAX_IMPORT_CSV_CHARS),
    confirm: z.literal(true),
    confirmDuplicates: z.boolean().optional(),
    skipDuplicates: z.boolean().optional(),
  })
  .strict();
export type ImportCommitInput = z.infer<typeof importCommitSchema>;
