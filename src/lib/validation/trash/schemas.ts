import { z } from "zod";
import {
  DEFAULT_TRASH_PAGE_SIZE,
  MAX_TRASH_PAGE_SIZE,
  TRASH_ENTITY_TYPES,
} from "./constants";

const entityIdSchema = z.string().trim().min(1).max(191);
const entityTypeSchema = z.enum(TRASH_ENTITY_TYPES);
const expectedVersionSchema = z.number().int().min(0);

export const listTrashQuerySchema = z.object({
  type: entityTypeSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_TRASH_PAGE_SIZE)
    .default(DEFAULT_TRASH_PAGE_SIZE),
});
export type ListTrashQuery = z.infer<typeof listTrashQuerySchema>;

export const trashTargetSchema = z
  .object({
    entityType: entityTypeSchema,
    entityId: entityIdSchema,
    expectedVersion: expectedVersionSchema,
  })
  .strict();
export type TrashTargetInput = z.infer<typeof trashTargetSchema>;

export const permanentDeleteSchema = z
  .object({
    entityType: entityTypeSchema,
    entityId: entityIdSchema,
    expectedVersion: expectedVersionSchema,
    confirmation: z.string().trim().min(1).max(320),
    password: z.string().min(1).max(128),
  })
  .strict();
export type PermanentDeleteInput = z.infer<typeof permanentDeleteSchema>;
