import { describe, expect, it } from "vitest";
import {
  CsvParseError,
  CSV_IMPORT_FIELDS,
  applyCsvMapping,
  buildImportTemplateCsv,
  mapCsvHeaders,
  normalizeImportDate,
  normalizeLeadSheetValues,
  neutralizeFormula,
  parseCsv,
  serializeCsv,
} from "@/lib/csv";

describe("RFC 4180 CSV parser", () => {
  it("handles BOM, CRLF, quoted commas, doubled quotes and embedded newlines", () => {
    const csv =
      '\ufeffBrand Name,Contact Email,Notes\r\n' +
      '"Acme, Inc.",asha@example.test,"Line one\nLine ""two"""\r\n' +
      "Beta Studio,beta@example.test,plain\r\n";
    const parsed = parseCsv(csv);
    expect(parsed.rowCount).toBe(2);
    expect(parsed.records[0]).toEqual(["Brand Name", "Contact Email", "Notes"]);
    expect(parsed.records[1]).toEqual([
      "Acme, Inc.",
      "asha@example.test",
      'Line one\nLine "two"',
    ]);
    expect(parsed.records[2]).toEqual(["Beta Studio", "beta@example.test", "plain"]);
  });

  it("accepts LF and a final field without trailing newline", () => {
    const parsed = parseCsv("Brand Name,City\nAcme,Pune");
    expect(parsed.records).toEqual([
      ["Brand Name", "City"],
      ["Acme", "Pune"],
    ]);
  });

  it("reports malformed quoting clearly", () => {
    expect(() => parseCsv('Brand Name\n"Unclosed')).toThrow(CsvParseError);
    expect(() => parseCsv('Brand Name\nBad "quote"')).toThrow(/unexpected quote/);
    expect(() => parseCsv('Brand Name\n"Acme"x')).toThrow(/closing quote/);
    expect(() => parseCsv("   ")).toThrow(/empty/i);
  });

  it("bounds size and row count", () => {
    expect(() => parseCsv("Brand Name\nAcme", { maxBytes: 5 })).toThrow(/too large/i);
    expect(() => parseCsv("Brand Name\nA\nB\nC", { maxRows: 2 })).toThrow(/too many rows/i);
  });
});

describe("CSV header mapping", () => {
  it("auto-maps supported headers and ignores unknown columns", () => {
    const { mapping } = mapCsvHeaders([
      "Brand Name",
      "Contact Email",
      "Contact Phone",
      "Services",
      "Mystery Column",
    ]);
    expect(mapping).toEqual({
      "Brand Name": "brandName",
      "Contact Email": "contactEmail",
      "Contact Phone": "contactPhone",
      Services: "services",
    });
  });

  it("validates explicit mappings, duplicates and required brand field", () => {
    expect(() => mapCsvHeaders(["Col A", "Email"])).toThrow(/brandName/);
    expect(() =>
      mapCsvHeaders(["Brand", "Other"], { Brand: "brandName", Other: "brandName" }),
    ).toThrow(/more than once/);
    expect(() =>
      mapCsvHeaders(["Brand"], { Brand: "passwordHash" }),
    ).toThrow(/Unsupported import field/);
    expect(() =>
      mapCsvHeaders(["Brand"], { Missing: "brandName" }),
    ).toThrow(/not found/);
    expect(() => mapCsvHeaders(["Brand", "Brand"])).toThrow(/Duplicate header/);
    const mapped = mapCsvHeaders(["Col A", "Col B"], {
      "Col A": "brandName",
      "Col B": "contactEmail",
    });
    expect(
      applyCsvMapping(["Col A", "Col B"], ["Acme", "a@b.co"], mapped.mapping),
    ).toEqual({ brandName: "Acme", contactEmail: "a@b.co" });
  });
});

describe("CSV serialization and formula neutralization", () => {
  it("neutralizes formula and whitespace-leading payloads", () => {
    expect(neutralizeFormula("=1+1")).toBe("'=1+1");
    expect(neutralizeFormula("  +SUM(A1)")).toBe("'  +SUM(A1)");
    expect(neutralizeFormula("@cmd")).toBe("'@cmd");
    expect(neutralizeFormula("-2")).toBe("'-2");
    expect(neutralizeFormula("\t=1")).toBe("'\t=1");
    expect(neutralizeFormula("\r=1")).toBe("'\r=1");
    expect(neutralizeFormula("normal text")).toBe("normal text");
  });

  it("quotes commas, quotes and newlines and round-trips through the parser", () => {
    const rows = [
      ["Brand Name", "Note"],
      ["Acme, Inc.", 'says "hi"\nnext line'],
      [" =formula", "ok"],
    ];
    const csv = serializeCsv(rows);
    expect(csv).toContain('"Acme, Inc."');
    expect(csv).toContain('"says ""hi""\nnext line"');
    expect(csv).toContain("' =formula");
    const parsed = parseCsv(csv);
    expect(parsed.records[1]).toEqual(["Acme, Inc.", 'says "hi"\nnext line']);
    expect(parsed.records[2]).toEqual(["' =formula", "ok"]);
  });
});

import { readFileSync } from "node:fs";

describe("lead-sheet regression", () => {
  it("maps screenshot-shaped synthetic headers and parses multiline notes", () => {
    const { records } = parseCsv(readFileSync(new URL("../fixtures/synthetic-leads.csv", import.meta.url), "utf8"));
    const mapped = mapCsvHeaders(records[0]);
    expect(mapped.mapping["Business name"]).toBe("brandName");
    expect(mapped.mapping["Lead ID"]).toBe("externalLeadId");
    expect(mapped.mapping["Email (sales-safe)"]).toBe("contactEmail");
    expect(applyCsvMapping(records[0], records[1], mapped.mapping).brandName).toBe("Sample, Studio");
    expect(records[1][19]).toBe("First line\nSecond line");
  });
  it("suggests mappings even when brand is unknown and allows correction", () => {
    const headers = ["Organisation", "Email", "Contact Email"];
    expect(mapCsvHeaders(headers, undefined, false).mapping).toEqual({ Email: "contactEmail" });
    expect(mapCsvHeaders(headers, { Organisation: "brandName", Email: "contactEmail" }).mapping.Organisation).toBe("brandName");
    expect(() => mapCsvHeaders(["Business name", " BUSINESS-NAME "])).toThrow(/Duplicate header/);
  });
  it("normalizes valid Indian dates without rolling invalid dates forward", () => {
    expect(normalizeImportDate("15/01/2030")).toBe("2030-01-14T18:30:00.000Z");
    expect(normalizeImportDate("31/02/2030")).toBe("31/02/2030");
  });
});

describe("lead-sheet value conversion", () => {
  it("converts the known status, priority, website and multi-contact forms", () => {
    const result = normalizeLeadSheetValues({
      stage: "Not contacted",
      priority: "C - Find contact first",
      website: "No website (only a link page listed)",
      contactPhone: "+91 90000 00001; +91 90000 00002",
      contactEmail: "a@example.test; b@example.test",
    });
    expect(result.values).toMatchObject({ stage: "NEW", priority: "COLD", website: "", contactPhone: "+91 90000 00001", contactEmail: "a@example.test" });
    expect(result.alternatePhones).toEqual(["+91 90000 00002"]);
    expect(result.alternateEmails).toEqual(["b@example.test"]);
    expect(result.changes).toHaveLength(5);
  });

  it("maps each priority grade and leaves unknown values for validation", () => {
    expect(normalizeLeadSheetValues({ priority: "A - Call first" }).values.priority).toBe("HOT");
    expect(normalizeLeadSheetValues({ priority: "B - Good" }).values.priority).toBe("WARM");
    const unknown = { priority: "D - Never", stage: "Maybe", website: "see notes" };
    expect(normalizeLeadSheetValues(unknown)).toMatchObject({ values: unknown, changes: [] });
  });

  it("treats Not checked as a blank website and flags C - Find contact first", () => {
    const result = normalizeLeadSheetValues({
      priority: "C - Find contact first",
      website: "Not checked",
    });
    expect(result.values).toMatchObject({ priority: "COLD", website: "" });
    expect(result.changes).toHaveLength(2);
    expect(result.flags).toEqual([expect.stringMatching(/find contact first/i)]);
  });
});

describe("CSV import template", () => {
  it("is generated from every importer field and has no sample data row", () => {
    const csv = buildImportTemplateCsv();
    const parsed = parseCsv(csv);
    expect(parsed.rowCount).toBe(0);
    expect(parsed.records).toEqual([[...CSV_IMPORT_FIELDS]]);
    const mapped = mapCsvHeaders(parsed.records[0]!);
    expect(Object.values(mapped.mapping)).toEqual([...CSV_IMPORT_FIELDS]);
  });
});
