import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_PERMANENT_DELETE_WARNING,
  DEFAULT_TRASH_PAGE_SIZE,
  EXPIRED_RESTORE_WARNING,
  MAX_TRASH_PAGE_SIZE,
  PERMANENT_DELETE_RATE_LIMIT,
  PERMANENT_DELETE_WARNING,
  TRASH_ENTITY_TYPES,
  TRASH_RETENTION_DAYS,
  isTrashEntityType,
  isWithinTrashRetention,
  listTrashQuerySchema,
  permanentDeleteConfirmationFor,
  permanentDeleteSchema,
  trashRestorableUntil,
  trashTargetSchema,
} from "@/lib/validation/trash";

describe("trash validation", () => {
  it("exposes the approved lifecycle entity types and retention", () => {
    expect(TRASH_ENTITY_TYPES).toEqual([
      "Client",
      "Contact",
      "CallLog",
      "Comment",
      "Attachment",
    ]);
    expect(TRASH_RETENTION_DAYS).toBe(30);
    expect(isTrashEntityType("Client")).toBe(true);
    expect(isTrashEntityType("User")).toBe(false);
    expect(isTrashEntityType(null)).toBe(false);
  });

  it("computes the 30-day restore window with an inclusive boundary", () => {
    const deletedAt = new Date("2026-12-01T10:00:00.000Z");
    const until = trashRestorableUntil(deletedAt);
    expect(until.toISOString()).toBe("2026-12-31T10:00:00.000Z");
    expect(isWithinTrashRetention(deletedAt, new Date("2026-12-31T10:00:00.000Z"))).toBe(
      true,
    );
    expect(isWithinTrashRetention(deletedAt, new Date("2026-12-31T10:00:00.001Z"))).toBe(
      false,
    );
  });

  it("builds exact permanent-delete confirmation strings", () => {
    expect(permanentDeleteConfirmationFor("Client", "abc123")).toBe("Client:abc123");
    expect(permanentDeleteConfirmationFor("Comment", "cmt")).toBe("Comment:cmt");
  });

  it("validates paginated list queries with a bounded page size", () => {
    const defaults = listTrashQuerySchema.parse({});
    expect(defaults).toEqual({ page: 1, pageSize: DEFAULT_TRASH_PAGE_SIZE });
    expect(listTrashQuerySchema.parse({ type: "CallLog", page: "2", pageSize: "5" })).toEqual(
      { type: "CallLog", page: 2, pageSize: 5 },
    );
    expect(
      listTrashQuerySchema.safeParse({ pageSize: String(MAX_TRASH_PAGE_SIZE + 1) }).success,
    ).toBe(false);
    expect(listTrashQuerySchema.safeParse({ page: "0" }).success).toBe(false);
    expect(listTrashQuerySchema.safeParse({ type: "User" }).success).toBe(false);
  });

  it("validates strict target and permanent-delete payloads", () => {
    expect(
      trashTargetSchema.parse({
        entityType: "Contact",
        entityId: " contact-1 ",
        expectedVersion: 2,
      }),
    ).toEqual({ entityType: "Contact", entityId: "contact-1", expectedVersion: 2 });
    expect(
      trashTargetSchema.safeParse({
        entityType: "Contact",
        entityId: "contact-1",
        expectedVersion: -1,
      }).success,
    ).toBe(false);
    expect(
      trashTargetSchema.safeParse({
        entityType: "Contact",
        entityId: "contact-1",
        expectedVersion: 0,
        extra: true,
      }).success,
    ).toBe(false);

    const permanent = permanentDeleteSchema.parse({
      entityType: "Client",
      entityId: "client-1",
      expectedVersion: 3,
      confirmation: " Client:client-1 ",
      password: "synthetic-password",
    });
    expect(permanent.confirmation).toBe("Client:client-1");
    expect(
      permanentDeleteSchema.safeParse({
        entityType: "Client",
        entityId: "client-1",
        expectedVersion: 3,
        confirmation: "Client:client-1",
      }).success,
    ).toBe(false);
    expect(
      permanentDeleteSchema.safeParse({
        entityType: "Client",
        entityId: "client-1",
        expectedVersion: 3,
        confirmation: "Client:client-1",
        password: "",
      }).success,
    ).toBe(false);
  });

  it("keeps clear warning copy and a strict password rate limit", () => {
    expect(PERMANENT_DELETE_WARNING).toMatch(/cannot be undone/i);
    expect(ATTACHMENT_PERMANENT_DELETE_WARNING).toMatch(/private-object deletion/i);
    expect(EXPIRED_RESTORE_WARNING).toMatch(/30-day restore window/i);
    expect(PERMANENT_DELETE_RATE_LIMIT.limit).toBeGreaterThan(0);
    expect(PERMANENT_DELETE_RATE_LIMIT.windowMs).toBeGreaterThan(0);
  });
});
