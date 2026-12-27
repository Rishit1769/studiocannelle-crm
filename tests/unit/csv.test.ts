import { describe, expect, it } from "vitest";
import {
  CsvParseError,
  applyCsvMapping,
  mapCsvHeaders,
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
