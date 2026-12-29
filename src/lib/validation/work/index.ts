import { z } from "zod";
import { CLIENT_STAGES, PRIORITIES } from "@/lib/validation/clients/constants";

export const EVENT_TYPES = ["MEETING", "FOLLOW_UP", "DEADLINE", "INTERNAL"] as const;
export type EventTypeValue = (typeof EVENT_TYPES)[number];
export const PROPOSAL_STATUSES = ["DRAFT", "SENT", "ACCEPTED", "DECLINED", "EXPIRED"] as const;
export const PROJECT_STATUSES = ["ONBOARDING", "ACTIVE", "ON_HOLD", "COMPLETED"] as const;
export const MILESTONE_STATES = ["PENDING", "IN_PROGRESS", "DONE"] as const;
export const ONBOARDING_CHECKLIST = ["Contract", "Advance payment", "Brief", "Assets", "Kickoff"];
export const DEFAULT_STALE_DAYS = 7;

const id = z.string().trim().min(1).max(191);
const title = z.string().trim().min(1, "A title is required.").max(200);
const longText = z.string().trim().max(10_000).nullable();
const date = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const money = z
  .string()
  .trim()
  .regex(/^\d{1,15}(\.\d{1,4})?$/, "Enter an amount with up to 4 decimal places.");
const currency = z.string().trim().regex(/^[A-Z]{3}$/, "Use a 3 letter currency code.");
const version = z.number().int().min(0);
const httpsUrl = z
  .url()
  .max(500)
  .refine((value) => /^https?:\/\//i.test(value), "Use an http(s) link.");

export const taskCreateSchema = z.strictObject({
  title,
  description: longText.optional(),
  columnId: id.default("todo"),
  clientId: id.nullable().optional(),
  projectId: id.nullable().optional(),
  assigneeId: id.nullable().optional(),
  dueAt: date.nullable().optional(),
  priority: z.enum(PRIORITIES).default("WARM"),
});
export const taskUpdateSchema = z.strictObject({
  expectedVersion: version,
  title: title.optional(),
  description: longText.optional(),
  clientId: id.nullable().optional(),
  projectId: id.nullable().optional(),
  assigneeId: id.nullable().optional(),
  dueAt: date.nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
});
export const taskMoveSchema = z.strictObject({
  expectedVersion: version,
  columnId: id,
  index: z.number().int().min(0).max(100_000),
});
export const columnRenameSchema = z.strictObject({ expectedVersion: version, name: z.string().trim().min(1).max(60) });
export const checklistAddSchema = z.strictObject({ label: z.string().trim().min(1).max(300) });
export const checklistToggleSchema = z.strictObject({ checked: z.boolean() });
export const commentSchema = z.strictObject({
  body: z.string().trim().min(1).max(5000),
  mentionUserIds: z.array(id).max(20).default([]),
});

export const eventCreateSchema = z.strictObject({
  type: z.enum(EVENT_TYPES),
  title,
  startsAt: date,
  endsAt: date,
  clientId: id.nullable().optional(),
  location: z.string().trim().max(300).nullable().optional(),
  link: httpsUrl.nullable().optional(),
  notes: longText.optional(),
  agenda: z.string().trim().max(10_000).nullable().optional(),
  attendeeIds: z.array(id).max(20).default([]),
  callLogId: id.optional(),
  confirmConflicts: z.boolean().optional(),
});
export const eventUpdateSchema = eventCreateSchema
  .omit({ callLogId: true, attendeeIds: true })
  .partial()
  .extend({ expectedVersion: version, attendeeIds: z.array(id).max(20).optional() });

export const rescheduleSchema = z.strictObject({
  kind: z.enum(["event", "task", "followup", "project", "milestone"]),
  id,
  expectedVersion: version,
  startsAt: date,
  endsAt: date.nullable().optional(),
  confirmConflicts: z.boolean().optional(),
});

export const stageMoveSchema = z.strictObject({
  expectedVersion: version,
  stage: z.enum(CLIENT_STAGES),
  nextAction: z.string().trim().max(2000).nullable().optional(),
  nextActionAt: date.nullable().optional(),
  lostReason: z.enum(["BUDGET", "TIMING", "CHOSE_ANOTHER", "NO_RESPONSE", "NOT_A_FIT", "OTHER"]).optional(),
  lostReasonDetail: z.string().trim().max(2000).optional(),
});

export const preferenceSchema = z.strictObject({
  inApp: z.boolean(),
  email: z.boolean(),
  reminders: z.boolean(),
  digest: z.boolean(),
  digestTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM."),
});

export const templateSchema = z
  .strictObject({
    serviceId: id,
    title,
    scope: z.string().trim().min(1).max(10_000),
    priceMin: money,
    priceMax: money,
    currency: currency.default("INR"),
    expectedVersion: version.optional(),
  })
  .refine((value) => Number(value.priceMin) <= Number(value.priceMax), {
    message: "Minimum price cannot exceed maximum price.",
    path: ["priceMin"],
  });

export const proposalCreateSchema = z.strictObject({
  clientId: id,
  scope: z.string().trim().min(1, "Scope is required.").max(20_000),
  amount: money,
  currency: currency.default("INR"),
  serviceIds: z.array(id).max(10).default([]),
  validUntil: date.nullable().optional(),
});
export const proposalUpdateSchema = z.strictObject({
  expectedVersion: version,
  scope: z.string().trim().min(1).max(20_000).optional(),
  amount: money.optional(),
  currency: currency.optional(),
  serviceIds: z.array(id).max(10).optional(),
  validUntil: date.nullable().optional(),
  status: z.enum(PROPOSAL_STATUSES).optional(),
});

export const projectCreateSchema = z.strictObject({
  clientId: id,
  name: title,
  ownerId: id,
  deadline: date.nullable().optional(),
  serviceIds: z.array(id).max(10).default([]),
});
export const projectUpdateSchema = z.strictObject({
  expectedVersion: version,
  name: title.optional(),
  ownerId: id.optional(),
  deadline: date.nullable().optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  deliveryStatus: z.enum(["NOT_STARTED", "IN_PROGRESS", "IN_REVIEW", "DELIVERED"]).optional(),
});
export const milestoneCreateSchema = z.strictObject({ title, dueAt: date.nullable().optional() });
export const milestoneUpdateSchema = z.strictObject({
  expectedVersion: version,
  title: title.optional(),
  dueAt: date.nullable().optional(),
  state: z.enum(MILESTONE_STATES).optional(),
});

export const emailTemplateSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10_000),
});
export const clientLinkSchema = z.strictObject({ label: z.string().trim().min(1).max(120), url: httpsUrl });
export const staleDaysSchema = z.strictObject({ staleDays: z.number().int().min(1).max(365) });
