import { describe, expect, it } from "vitest";
import {
  createClientSchema,
  createSavedViewSchema,
  deleteSavedViewSchema,
  exportClientsQuerySchema,
  importCommitSchema,
  importPreviewSchema,
  isHttpUrl,
  isValidIsoDateString,
  listClientsQuerySchema,
  updateClientSchema,
  updateSavedViewSchema,
} from "@/lib/validation/clients";

const FUTURE = "2030-01-01T10:00:00.000Z";

describe("ISO date parsing", () => {
  it("accepts real calendar dates and rejects rollover dates", () => {
    expect(isValidIsoDateString(FUTURE)).toBe(true);
    expect(isValidIsoDateString("2028-02-29T10:00:00Z")).toBe(true);
    expect(isValidIsoDateString("2027-02-29T10:00:00Z")).toBe(false);
    expect(isValidIsoDateString("2026-02-30T10:00:00.000Z")).toBe(false);
    expect(isValidIsoDateString("2026-13-01T10:00:00Z")).toBe(false);
    expect(isValidIsoDateString("2026-04-31T10:00:00Z")).toBe(false);
    expect(isValidIsoDateString("2026-01-01T24:00:00Z")).toBe(false);
    expect(isValidIsoDateString("2026-01-01T10:60:00Z")).toBe(false);
    expect(isValidIsoDateString("2026-01-01T10:00:00+99:00")).toBe(false);
    expect(
      createClientSchema.safeParse({
        brandName: "Acme",
        nextAction: "Call",
        nextActionAt: "2026-02-30T10:00:00.000Z",
      }).success,
    ).toBe(false);
  });
});

describe("website and social link validation", () => {
  it("allows http(s) URLs and rejects javascript/data and other schemes", () => {
    expect(isHttpUrl("https://studio.example/work")).toBe(true);
    expect(isHttpUrl("http://studio.example")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("data:text/html,hello")).toBe(false);
    expect(isHttpUrl("ftp://studio.example")).toBe(false);
    expect(isHttpUrl("not a url")).toBe(false);

    expect(
      createClientSchema.safeParse({
        brandName: "Acme",
        nextAction: "Call",
        nextActionAt: FUTURE,
        website: "https://acme.example",
        socialLinks: [{ label: "Instagram", url: "https://instagram.com/acme" }],
      }).success,
    ).toBe(true);

    expect(
      createClientSchema.safeParse({
        brandName: "Acme",
        nextAction: "Call",
        nextActionAt: FUTURE,
        website: "javascript:alert(1)",
      }).success,
    ).toBe(false);

    expect(
      createClientSchema.safeParse({
        brandName: "Acme",
        nextAction: "Call",
        nextActionAt: FUTURE,
        socialLinks: { instagram: "data:text/html,evil" },
      }).success,
    ).toBe(false);

    expect(
      updateClientSchema.safeParse({
        expectedVersion: 0,
        socialLinks: [{ label: "Site", url: "javascript:void(0)" }],
      }).success,
    ).toBe(false);
  });
});

describe("saved view validation", () => {
  const validView = {
    name: "Hot follow-ups",
    filters: {
      view: "today",
      priority: "HOT",
      nextActionFrom: "2027-01-01T00:00:00+05:30",
    },
    columns: [
      { key: "brandName", visible: true },
      { key: "stage", visible: false },
    ],
    sort: { by: "nextActionAt", order: "asc" },
  };

  it("accepts supported filters, columns and sorting with normalized dates", () => {
    const parsed = createSavedViewSchema.parse(validView);
    expect(parsed.name).toBe("Hot follow-ups");
    expect(parsed.filters.nextActionFrom).toBe("2026-12-31T18:30:00.000Z");
    expect(parsed.columns).toHaveLength(2);
    expect(parsed.sort).toEqual({ by: "nextActionAt", order: "asc" });
  });

  it("rejects unsupported filters, columns, sorts, duplicate columns and empty updates", () => {
    expect(
      createSavedViewSchema.safeParse({ ...validView, filters: { password: "x" } }).success,
    ).toBe(false);
    expect(
      createSavedViewSchema.safeParse({ ...validView, filters: { stage: "NOPE" } }).success,
    ).toBe(false);
    expect(
      createSavedViewSchema.safeParse({
        ...validView,
        columns: [{ key: "passwordHash", visible: true }],
      }).success,
    ).toBe(false);
    expect(
      createSavedViewSchema.safeParse({
        ...validView,
        columns: [
          { key: "stage", visible: true },
          { key: "stage", visible: false },
        ],
      }).success,
    ).toBe(false);
    expect(
      createSavedViewSchema.safeParse({ ...validView, sort: { by: "password", order: "asc" } })
        .success,
    ).toBe(false);
    expect(
      createSavedViewSchema.safeParse({ ...validView, columns: [] }).success,
    ).toBe(false);
    expect(updateSavedViewSchema.safeParse({}).success).toBe(false);
    expect(
      updateSavedViewSchema.safeParse({
        expectedUpdatedAt: "2027-01-01T00:00:00.000Z",
        columns: validView.columns,
      }).success,
    ).toBe(true);
    expect(
      updateSavedViewSchema.safeParse({
        columns: validView.columns,
      }).success,
    ).toBe(false);
    expect(
      updateSavedViewSchema.safeParse({
        expectedUpdatedAt: "not-a-date",
        columns: validView.columns,
      }).success,
    ).toBe(false);
    expect(
      updateSavedViewSchema.safeParse({
        expectedUpdatedAt: "2027-01-01T00:00:00.000Z",
      }).success,
    ).toBe(false);
    expect(
      deleteSavedViewSchema.safeParse({ expectedUpdatedAt: "2027-01-01T00:00:00Z" })
        .success,
    ).toBe(true);
    expect(deleteSavedViewSchema.safeParse({}).success).toBe(false);
    expect(
      deleteSavedViewSchema.safeParse({ expectedUpdatedAt: "not-a-date" }).success,
    ).toBe(false);
  });
});

describe("open view filter validation", () => {
  it("accepts view=open for list, export and saved view filters", () => {
    expect(listClientsQuerySchema.parse({ view: "open" }).view).toBe("open");
    expect(exportClientsQuerySchema.parse({ view: "open" }).view).toBe("open");
    expect(
      createSavedViewSchema.parse({
        name: "Open leads",
        filters: { view: "open" },
        columns: [{ key: "brandName", visible: true }],
        sort: { by: "nextActionAt", order: "asc" },
      }).filters.view,
    ).toBe("open");
  });
});

describe("export and import request validation", () => {
  it("requires ids for selected exports and validates CSV limits", () => {
    expect(exportClientsQuerySchema.safeParse({ scope: "selected" }).success).toBe(false);
    expect(exportClientsQuerySchema.safeParse({ scope: "selected", ids: " " }).success).toBe(false);
    expect(
      exportClientsQuerySchema.safeParse({ scope: "selected", ids: "a,b" }).success,
    ).toBe(true);
    expect(exportClientsQuerySchema.safeParse({ scope: "everything" }).success).toBe(false);
    expect(exportClientsQuerySchema.safeParse({ sort: "passwordHash" }).success).toBe(false);
  });

  it("requires explicit confirm on import commit and allows optional mapping", () => {
    expect(importPreviewSchema.safeParse({ csv: "Brand Name\nAcme" }).success).toBe(true);
    expect(
      importPreviewSchema.safeParse({ csv: "", sourceName: "x" }).success,
    ).toBe(false);
    expect(
      importPreviewSchema.safeParse({
        csv: "x",
        mapping: { Brand: "brandName", Extra: null },
      }).success,
    ).toBe(true);
    expect(
      importCommitSchema.safeParse({ batchId: "b1", csv: "x", confirm: false }).success,
    ).toBe(false);
    expect(
      importCommitSchema.safeParse({ batchId: "b1", csv: "x", confirm: true }).success,
    ).toBe(true);
  });
});
