import { describe, expect, it } from "vitest";
import {
  CLIENT_STAGES,
  SERVICE_CATALOG,
  contactCreateSchema,
  createClientSchema,
  getCalendarDayBounds,
  getStageInvariantIssues,
  listClientsQuerySchema,
  normalizeBrandName,
  normalizeEmail,
  normalizePhone,
  resolveTimeZone,
  updateClientSchema,
} from "@/lib/validation/clients";

const FUTURE = "2030-01-01T10:00:00.000Z";

describe("client normalization", () => {
  it("normalizes brand, email and phone consistently", () => {
    expect(normalizeBrandName("  Acme   Studio\u00a0LLP ")).toBe("acme studio llp");
    expect(normalizeEmail("  Person@Example.TEST ")).toBe("person@example.test");
    expect(normalizePhone("+91 (98765) 43210")).toBe("919876543210");
  });
});

describe("client input schemas", () => {
  it("requires a non-empty brand and rejects unknown fields", () => {
    const emptyBrand = createClientSchema.safeParse({
      brandName: "   ",
      nextAction: "Call",
      nextActionAt: FUTURE,
    });
    expect(emptyBrand.success).toBe(false);
    const unknownField = createClientSchema.safeParse({
      brandName: "Acme",
      nextAction: "Call",
      nextActionAt: FUTURE,
      passwordHash: "nope",
    });
    expect(unknownField.success).toBe(false);
  });

  it("normalizes contact email/phone and decimal/date values", () => {
    const parsed = createClientSchema.parse({
      brandName: "  Acme  ",
      estimatedValue: "12500.50",
      currency: "inr",
      expectedCloseMonth: "2027-03",
      nextAction: "Follow up",
      nextActionAt: "2026-12-27T09:00:00+05:30",
      contacts: [
        {
          name: "  Asha Rao ",
          email: " ASHA@Example.Test ",
          phone: " +91 98765 43210 ",
        },
      ],
    });
    expect(parsed.brandName).toBe("Acme");
    expect(parsed.estimatedValue).toBe("12500.50");
    expect(parsed.currency).toBe("INR");
    expect(parsed.nextActionAt?.toISOString()).toBe("2026-12-27T03:30:00.000Z");
    expect(parsed.contacts?.[0]?.name).toBe("Asha Rao");
    expect(parsed.contacts?.[0]?.email).toBe("asha@example.test");
    expect(parsed.contacts?.[0]?.phone).toBe("+91 98765 43210");
  });

  it("rejects numeric currency values, bad decimals and non-ISO dates", () => {
    expect(
      createClientSchema.safeParse({
        brandName: "Acme",
        estimatedValue: 12.5,
        nextAction: "Call",
        nextActionAt: FUTURE,
      }).success,
    ).toBe(false);
    expect(
      createClientSchema.safeParse({
        brandName: "Acme",
        estimatedValue: "-1",
        nextAction: "Call",
        nextActionAt: FUTURE,
      }).success,
    ).toBe(false);
    expect(
      createClientSchema.safeParse({
        brandName: "Acme",
        estimatedValue: "12.34567",
        nextAction: "Call",
        nextActionAt: FUTURE,
      }).success,
    ).toBe(false);
    expect(
      createClientSchema.safeParse({
        brandName: "Acme",
        nextAction: "Call",
        nextActionAt: "27/12/2026",
      }).success,
    ).toBe(false);
  });

  it("validates update payloads require expectedVersion and an editable field", () => {
    expect(updateClientSchema.safeParse({ priority: "HOT" }).success).toBe(false);
    expect(updateClientSchema.safeParse({ expectedVersion: 0 }).success).toBe(false);
    expect(
      updateClientSchema.safeParse({ expectedVersion: 0, priority: "HOT" }).success,
    ).toBe(true);
  });

  it("validates contact payloads", () => {
    expect(contactCreateSchema.safeParse({ name: " " }).success).toBe(false);
    expect(contactCreateSchema.safeParse({ name: "Asha", email: "bad" }).success).toBe(false);
    expect(
      contactCreateSchema.safeParse({ name: "Asha", email: "A@B.CO" }).success,
    ).toBe(true);
  });

  it("caps pagination and uses a sort allowlist", () => {
    expect(listClientsQuerySchema.parse({}).pageSize).toBe(20);
    expect(listClientsQuerySchema.parse({}).view).toBe("all");
    expect(listClientsQuerySchema.safeParse({ pageSize: "101" }).success).toBe(false);
    expect(listClientsQuerySchema.safeParse({ sort: "passwordHash" }).success).toBe(false);
    expect(listClientsQuerySchema.safeParse({ order: "sideways" }).success).toBe(false);
    expect(listClientsQuerySchema.safeParse({ sort: "clientCode", order: "asc" }).success).toBe(true);
  });

  it("exposes the approved stable service catalog keys", () => {
    expect(SERVICE_CATALOG.map((service) => service.key)).toEqual([
      "brand_identity",
      "digital_experiences",
      "creative_direction",
      "other",
    ]);
  });
});

describe("stage invariants", () => {
  const now = new Date("2026-12-27T10:00:00.000Z");

  it("requires next action and date for every open stage including nurture", () => {
    for (const stage of CLIENT_STAGES.filter((value) => value !== "WON" && value !== "LOST")) {
      const issues = getStageInvariantIssues(
        { stage, nextAction: " ", nextActionAt: null, lostReason: null, lostReasonDetail: null },
        now,
      );
      expect(issues.map((issue) => issue.code)).toContain("NEXT_ACTION_REQUIRED");
      expect(issues.map((issue) => issue.code)).toContain("NEXT_ACTION_DATE_REQUIRED");
    }
  });

  it("requires a future check-back date for nurture", () => {
    const past = getStageInvariantIssues(
      {
        stage: "NURTURE",
        nextAction: "Check in",
        nextActionAt: new Date("2026-12-27T09:59:59.000Z"),
        lostReason: null,
        lostReasonDetail: null,
      },
      now,
    );
    expect(past.map((issue) => issue.code)).toContain("NURTURE_DATE_FUTURE");
    const future = getStageInvariantIssues(
      {
        stage: "NURTURE",
        nextAction: "Check in",
        nextActionAt: new Date("2026-12-27T10:00:01.000Z"),
        lostReason: null,
        lostReasonDetail: null,
      },
      now,
    );
    expect(future).toEqual([]);
  });

  it("requires lost reason and Other detail only for Lost", () => {
    expect(
      getStageInvariantIssues(
        { stage: "LOST", nextAction: null, nextActionAt: null, lostReason: null, lostReasonDetail: null },
        now,
      ).map((issue) => issue.code),
    ).toContain("LOST_REASON_REQUIRED");
    expect(
      getStageInvariantIssues(
        {
          stage: "LOST",
          nextAction: null,
          nextActionAt: null,
          lostReason: "OTHER",
          lostReasonDetail: " ",
        },
        now,
      ).map((issue) => issue.code),
    ).toContain("LOST_REASON_DETAIL_REQUIRED");
    expect(
      getStageInvariantIssues(
        {
          stage: "LOST",
          nextAction: null,
          nextActionAt: null,
          lostReason: "OTHER",
          lostReasonDetail: "Chose an in-house team",
        },
        now,
      ),
    ).toEqual([]);
    expect(
      getStageInvariantIssues(
        { stage: "NEW", nextAction: "Call", nextActionAt: now, lostReason: "BUDGET", lostReasonDetail: null },
        now,
      ).map((issue) => issue.code),
    ).toContain("LOST_REASON_NOT_ALLOWED");
  });

  it("does not require a next action for closed Won/Lost", () => {
    expect(
      getStageInvariantIssues(
        { stage: "WON", nextAction: null, nextActionAt: null, lostReason: null, lostReasonDetail: null },
        now,
      ),
    ).toEqual([]);
    expect(
      getStageInvariantIssues(
        { stage: "LOST", nextAction: null, nextActionAt: null, lostReason: "BUDGET", lostReasonDetail: null },
        now,
      ),
    ).toEqual([]);
  });
});

describe("timezone calendar boundaries", () => {
  it("computes Asia/Kolkata local day boundaries in UTC", () => {
    const bounds = getCalendarDayBounds(new Date("2026-12-27T20:00:00.000Z"), "Asia/Kolkata");
    expect(bounds.start.toISOString()).toBe("2026-12-27T18:30:00.000Z");
    expect(bounds.end.toISOString()).toBe("2026-12-28T18:30:00.000Z");
  });

  it("handles a 23-hour DST day in America/New_York", () => {
    const bounds = getCalendarDayBounds(new Date("2026-03-08T15:00:00.000Z"), "America/New_York");
    expect(bounds.start.toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(bounds.end.toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });

  it("falls back to Asia/Kolkata for invalid time zones", () => {
    expect(resolveTimeZone("Not/AZone")).toBe("Asia/Kolkata");
  });
});
