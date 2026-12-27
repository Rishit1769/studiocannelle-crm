import { z } from "zod";
import {
  CALL_NEXT_ACTION_MAX_LENGTH,
  CALL_OUTCOMES,
  CALL_TEXT_MAX_LENGTH,
  COMMENT_BODY_MAX_LENGTH,
  DEFAULT_CALL_NOTES_PAGE_SIZE,
  DEFAULT_COMMENTS_PAGE_SIZE,
  MAX_CALL_NOTES_PAGE_SIZE,
  MAX_COMMENT_MENTIONS,
  MAX_COMMENTS_PAGE_SIZE,
} from "./constants";

function nullableTrimmed(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => (value === null || value.length === 0 ? null : value));
}

export function parseIsoDateTime(value: string): Date | null {
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)
  ) {
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

const isoDateTimeSchema = z
  .string()
  .trim()
  .refine((value) => parseIsoDateTime(value) !== null, "Enter a valid ISO-8601 UTC date-time.")
  .transform((value) => parseIsoDateTime(value) as Date);

const nullableIsoDateTimeSchema = z
  .string()
  .trim()
  .nullable()
  .transform((value, ctx) => {
    if (value === null || value.length === 0) return null;
    const parsed = parseIsoDateTime(value);
    if (!parsed) {
      ctx.addIssue({ code: "custom", message: "Enter a valid ISO-8601 UTC date-time." });
      return z.NEVER;
    }
    return parsed;
  });

const optionalBooleanQuery = z.preprocess((value) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "") return undefined;
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}, z.boolean().optional());

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const noteContentFields = {
  businessInfo: nullableTrimmed(CALL_TEXT_MAX_LENGTH).optional(),
  discussion: nullableTrimmed(CALL_TEXT_MAX_LENGTH).optional(),
  needs: nullableTrimmed(CALL_TEXT_MAX_LENGTH).optional(),
  budgetTimeline: nullableTrimmed(CALL_TEXT_MAX_LENGTH).optional(),
  objections: nullableTrimmed(CALL_TEXT_MAX_LENGTH).optional(),
  nextAction: nullableTrimmed(CALL_NEXT_ACTION_MAX_LENGTH).optional(),
  nextActionAt: nullableIsoDateTimeSchema.optional(),
  needsTeamInput: z.boolean().optional(),
};

export const publishCallNoteSchema = z
  .object({
    clientId: z.string().trim().min(1).max(191),
    contactId: z.string().trim().min(1).max(191),
    expectedClientVersion: z.number().int().min(0),
    calledAt: isoDateTimeSchema,
    outcome: z.enum(CALL_OUTCOMES),
    ...noteContentFields,
    confirmNextActionOverride: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const discussion = value.discussion?.trim() ?? "";
    if (value.outcome !== "NO_ANSWER" && !discussion) {
      ctx.addIssue({
        code: "custom",
        path: ["discussion"],
        message: "Discussion is required unless the outcome is No answer.",
      });
    }
    const hasAction = Boolean(value.nextAction);
    const hasActionAt = value.nextActionAt !== undefined && value.nextActionAt !== null;
    if (hasAction !== hasActionAt) {
      ctx.addIssue({
        code: "custom",
        path: [hasAction ? "nextActionAt" : "nextAction"],
        message: "Next action and date must be provided together.",
      });
    }
  });
export type PublishCallNoteInput = z.infer<typeof publishCallNoteSchema>;

export const callDraftPayloadSchema = z
  .object({
    contactId: z.string().trim().max(191).nullable().optional(),
    calledAt: nullableIsoDateTimeSchema.optional(),
    outcome: z.enum(CALL_OUTCOMES).nullable().optional(),
    ...noteContentFields,
  })
  .strict();
export type CallDraftPayload = z.infer<typeof callDraftPayloadSchema>;

export const upsertCallDraftSchema = z
  .object({
    clientId: z.string().trim().min(1).max(191),
    payload: callDraftPayloadSchema,
  })
  .strict();
export type UpsertCallDraftInput = z.infer<typeof upsertCallDraftSchema>;

export const discardCallDraftSchema = z
  .object({
    clientId: z.string().trim().min(1).max(191),
  })
  .strict();
export type DiscardCallDraftInput = z.infer<typeof discardCallDraftSchema>;

export const listCallNotesQuerySchema = z
  .object({
    clientId: z.string().trim().min(1).max(191),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_CALL_NOTES_PAGE_SIZE)
      .default(DEFAULT_CALL_NOTES_PAGE_SIZE),
    unseen: optionalBooleanQuery,
    outcome: z.preprocess(emptyToUndefined, z.enum(CALL_OUTCOMES).optional()),
    updatedSince: z.preprocess(emptyToUndefined, isoDateTimeSchema.optional()),
  })
  .strict();
export type ListCallNotesQuery = z.infer<typeof listCallNotesQuerySchema>;

export const callContextQuerySchema = z
  .object({
    clientId: z.string().trim().min(1).max(191),
  })
  .strict();

export const getCallDraftQuerySchema = callContextQuerySchema;

const sanitizeCommentBody = (value: string) =>
  value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

export const createCommentSchema = z
  .object({
    body: z
      .string()
      .transform((value) => sanitizeCommentBody(value).trim())
      .refine((value) => value.length > 0, "Comment body is required.")
      .refine(
        (value) => value.length <= COMMENT_BODY_MAX_LENGTH,
        `Comment body must be at most ${COMMENT_BODY_MAX_LENGTH} characters.`,
      ),
    mentionUserIds: z.array(z.string().trim().min(1).max(191)).max(MAX_COMMENT_MENTIONS).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const ids = value.mentionUserIds ?? [];
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({
        code: "custom",
        path: ["mentionUserIds"],
        message: "Each mentioned member may be listed only once.",
      });
    }
  });
export type CreateCommentInput = z.infer<typeof createCommentSchema>;

export const listCommentsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_COMMENTS_PAGE_SIZE)
      .default(DEFAULT_COMMENTS_PAGE_SIZE),
  })
  .strict();
export type ListCommentsQuery = z.infer<typeof listCommentsQuerySchema>;
