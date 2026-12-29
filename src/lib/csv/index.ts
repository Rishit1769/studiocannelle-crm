import { DateTime } from "luxon";
import { CSV_LIMITS } from "@/lib/validation/clients/constants";

export class CsvParseError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CsvParseError";
    this.code = code;
  }
}

export type CsvParseOptions = {
  maxBytes?: number;
  maxRows?: number;
};

export type ParsedCsv = {
  records: string[][];
  rowCount: number;
};

/**
 * RFC 4180 parser: quoted fields, doubled quotes, commas, embedded newlines,
 * CRLF/LF record separators and a leading UTF-8 BOM. Size and row count are
 * bounded and reported with clear errors.
 */
export function parseCsv(input: string, options: CsvParseOptions = {}): ParsedCsv {
  const maxBytes = options.maxBytes ?? CSV_LIMITS.maxBytes;
  const maxRows = options.maxRows ?? CSV_LIMITS.maxRows;
  const byteLength = new TextEncoder().encode(input).length;
  if (byteLength > maxBytes) {
    throw new CsvParseError(
      "CSV_TOO_LARGE",
      `CSV is too large (${byteLength} bytes). Maximum allowed is ${maxBytes} bytes.`,
    );
  }

  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (text.trim().length === 0) {
    throw new CsvParseError("CSV_EMPTY", "CSV file is empty.");
  }

  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let closedQuote = false;
  let index = 0;

  const finishRecord = () => {
    row.push(field);
    field = "";
    closedQuote = false;
    records.push(row);
    row = [];
    if (records.length > maxRows + 1) {
      throw new CsvParseError(
        "CSV_TOO_MANY_ROWS",
        `CSV has too many rows. Maximum allowed is ${maxRows} data rows.`,
      );
    }
  };

  while (index < text.length) {
    const char = text[index]!;

    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        closedQuote = true;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }

    if (closedQuote) {
      if (char === ",") {
        row.push(field);
        field = "";
        closedQuote = false;
        index += 1;
        continue;
      }
      if (char === "\r" || char === "\n") {
        if (char === "\r" && text[index + 1] === "\n") index += 2;
        else index += 1;
        finishRecord();
        continue;
      }
      throw new CsvParseError(
        "CSV_MALFORMED",
        `Row ${records.length + 1}: unexpected character after a closing quote.`,
      );
    }

    if (char === '"') {
      if (field.length > 0) {
        throw new CsvParseError(
          "CSV_MALFORMED",
          `Row ${records.length + 1}: unexpected quote inside an unquoted field.`,
        );
      }
      inQuotes = true;
      index += 1;
      continue;
    }

    if (char === ",") {
      row.push(field);
      field = "";
      index += 1;
      continue;
    }

    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 2;
      else index += 1;
      finishRecord();
      continue;
    }

    field += char;
    index += 1;
  }

  if (inQuotes) {
    throw new CsvParseError("CSV_UNTERMINATED_QUOTE", "CSV contains an unterminated quoted field.");
  }
  if (field.length > 0 || row.length > 0 || closedQuote) {
    finishRecord();
  }

  if (records.length === 0) {
    throw new CsvParseError("CSV_EMPTY", "CSV file is empty.");
  }

  return { records, rowCount: Math.max(0, records.length - 1) };
}

/**
 * Spreadsheet formula neutralization: cells whose first non-whitespace
 * character is =, +, - or @, or that begin with tab/CR/LF, are prefixed with
 * an apostrophe so spreadsheet programs treat them as text.
 */
export function neutralizeFormula(value: string): string {
  if (value.length === 0) return value;
  if (/^[\t\r\n]/.test(value) || /^[\s\u00a0]*[=+\-@]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeCsv(
  rows: Array<Array<string | number | null | undefined>>,
  options: { neutralizeFormulas?: boolean } = {},
): string {
  const neutralizeFormulas = options.neutralizeFormulas ?? true;
  return (
    rows
      .map((row) =>
        row
          .map((cell) => {
            const raw = cell === null || cell === undefined ? "" : String(cell);
            const safe = neutralizeFormulas ? neutralizeFormula(raw) : raw;
            return escapeCsvCell(safe);
          })
          .join(","),
      )
      .join("\r\n") + "\r\n"
  );
}

export const CSV_IMPORT_FIELDS = [
  "brandName",
  "externalLeadId",
  "website",
  "socialLinks",
  "industry",
  "city",
  "source",
  "stage",
  "priority",
  "ownerEmail",
  "estimatedValue",
  "currency",
  "expectedCloseMonth",
  "nextAction",
  "nextActionAt",
  "lostReason",
  "lostReasonDetail",
  "doNotContact",
  "doNotContactReason",
  "doNotContactConfirmed",
  "contactName",
  "contactTitle",
  "contactPhone",
  "contactEmail",
  "services",
  "serviceOtherDetail",
] as const;

export type CsvImportField = (typeof CSV_IMPORT_FIELDS)[number];

export const REQUIRED_CSV_FIELDS: CsvImportField[] = ["brandName"];

const HEADER_ALIASES: Record<string, CsvImportField> = {
  brandname: "brandName",
  businessname: "brandName",
  leadid: "externalLeadId",
  externalleadid: "externalLeadId",
  companyname: "brandName",
  brand: "brandName",
  client: "brandName",
  clientname: "brandName",
  name: "brandName",
  website: "website",
  url: "website",
  sociallinks: "socialLinks",
  social: "socialLinks",
  industry: "industry",
  city: "city",
  source: "source",
  leadsource: "source",
  foundin: "source",
  district: "city",
  category: "industry",
  stage: "stage",
  status: "stage",
  priority: "priority",
  owneremail: "ownerEmail",
  owner: "ownerEmail",
  estimatedvalue: "estimatedValue",
  value: "estimatedValue",
  currency: "currency",
  expectedclosemonth: "expectedCloseMonth",
  nextaction: "nextAction",
  nextactionat: "nextActionAt",
  nextactiondate: "nextActionAt",
  lostreason: "lostReason",
  lostreasondetail: "lostReasonDetail",
  donotcontact: "doNotContact",
  dnc: "doNotContact",
  donotcontactreason: "doNotContactReason",
  donotcontactconfirmed: "doNotContactConfirmed",
  contactname: "contactName",
  primarycontact: "contactName",
  contacttitle: "contactTitle",
  contactphone: "contactPhone",
  phone: "contactPhone",
  contactemail: "contactEmail",
  email: "contactEmail",
  emailsalessafe: "contactEmail",
  nextfollowup: "nextActionAt",
  whattopitch: "nextAction",
  services: "services",
  service: "services",
  serviceotherdetail: "serviceOtherDetail",
  otherdetail: "serviceOtherDetail",
};

export function normalizeCsvHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export type CsvHeaderMapping = Record<string, CsvImportField>;

/**
 * Maps CSV headers to supported import fields. Either auto-maps by normalized
 * header aliases or validates an explicit mapping (raw header -> field).
 */
export function mapCsvHeaders(
  rawHeaders: string[],
  explicitMapping?: Record<string, string | null>,
  requireBrand = true,
): { headers: string[]; mapping: CsvHeaderMapping } {
  const headers = rawHeaders.map((header) => header.trim());
  const seenHeaders = new Set<string>();
  const seenNormalized = new Set<string>();
  for (const header of headers) {
    const normalized = normalizeCsvHeader(header);
    if (!normalized) throw new CsvParseError("CSV_INVALID_HEADER", "CSV contains an empty header.");
    if (seenNormalized.has(normalized)) {
      throw new CsvParseError("CSV_DUPLICATE_HEADER", `Duplicate header "${header}".`);
    }
    seenHeaders.add(header);
    seenNormalized.add(normalized);
  }

  const mapping: CsvHeaderMapping = Object.create(null);
  const usedFields = new Set<CsvImportField>();

  if (explicitMapping) {
    for (const [rawHeader, rawField] of Object.entries(explicitMapping)) {
      const header = rawHeader.trim();
      if (!seenHeaders.has(header)) {
        throw new CsvParseError("CSV_MAPPING_INVALID", `Mapped header "${rawHeader}" was not found.`);
      }
      if (rawField === null || rawField === undefined || rawField.trim() === "") continue;
      const field = rawField.trim() as CsvImportField;
      if (!(CSV_IMPORT_FIELDS as readonly string[]).includes(field)) {
        throw new CsvParseError(
          "CSV_MAPPING_INVALID",
          `Unsupported import field "${rawField}".`,
        );
      }
      if (usedFields.has(field)) {
        throw new CsvParseError(
          "CSV_MAPPING_INVALID",
          `Field "${field}" is mapped more than once.`,
        );
      }
      mapping[header] = field;
      usedFields.add(field);
    }
  } else {
    for (const header of headers) {
      const field = HEADER_ALIASES[normalizeCsvHeader(header)];
      if (!field || !Object.hasOwn(HEADER_ALIASES, normalizeCsvHeader(header))) continue;
      if (usedFields.has(field)) continue;
      mapping[header] = field;
      usedFields.add(field);
    }
  }

  for (const required of REQUIRED_CSV_FIELDS) {
    if (requireBrand && !usedFields.has(required)) {
      throw new CsvParseError(
        "CSV_MAPPING_INVALID",
        `Required field "${required}" must be mapped to a CSV column.`,
      );
    }
  }

  return { headers, mapping };
}

export function applyCsvMapping(
  headerRow: string[],
  record: string[],
  mapping: CsvHeaderMapping,
): Partial<Record<CsvImportField, string>> {
  const result: Partial<Record<CsvImportField, string>> = {};
  headerRow.forEach((rawHeader, columnIndex) => {
    const header = rawHeader.trim();
    const field = Object.hasOwn(mapping, header) ? mapping[header] : undefined;
    if (!field) return;
    result[field] = (record[columnIndex] ?? "").trim();
  });
  return result;
}

export function isBlankCsvRecord(record: string[]): boolean {
  return record.every((cell) => cell.trim().length === 0);
}

/** Date-only lead-sheet values use midnight in the studio's business timezone. */
export function normalizeImportDate(value: string): string {
  const text = value.trim();
  const formats = ["yyyy-MM-dd", "d/M/yyyy", "d-M-yyyy", "d MMM yyyy", "d MMMM yyyy", "yyyy-MM-dd HH:mm", "d/M/yyyy HH:mm"];
  for (const format of formats) {
    const date = DateTime.fromFormat(text, format, { zone: "Asia/Kolkata", locale: "en-IN" });
    if (date.isValid) return date.toUTC().toISO()!;
  }
  return text;
}

const LEAD_SHEET_PRIORITIES: Record<string, string> = { A: "HOT", B: "WARM", C: "COLD" };
const NO_WEBSITE = /^(not found|not checked|none|n\/?a|-|no website\b.*)$/i;

export type NormalizedLeadValues = {
  values: Partial<Record<CsvImportField, string>>;
  /** Fields whose cell text was converted, with a sentence describing the conversion. */
  changes: Array<{ field: CsvImportField; note: string }>;
  /** Non-blocking row flags that need attention before outreach. */
  flags: string[];
  alternatePhones: string[];
  alternateEmails: string[];
};

/** Header-only CSV generated from the supported import fields (no sample rows). */
export function buildImportTemplateCsv(): string {
  return serializeCsv([[...CSV_IMPORT_FIELDS]]);
}

/**
 * Converts the studio lead-sheet conventions into CRM values. Only these known
 * forms are converted; anything else is left for validation to reject.
 */
export function normalizeLeadSheetValues(
  input: Partial<Record<CsvImportField, string>>,
): NormalizedLeadValues {
  const values = { ...input };
  const changes: NormalizedLeadValues["changes"] = [];
  const flags: string[] = [];
  const set = (field: CsvImportField, next: string, note: string) => {
    values[field] = next;
    changes.push({ field, note });
  };

  const stage = values.stage?.trim() ?? "";
  if (/^not[\s_-]*contacted$/i.test(stage)) set("stage", "NEW", `Status "${stage}" imports as stage NEW.`);

  const priority = values.priority?.trim() ?? "";
  const grade = /^([ABC])\s*-\s*\S/i.exec(priority)?.[1]?.toUpperCase();
  if (grade) {
    const mapped = LEAD_SHEET_PRIORITIES[grade]!;
    set("priority", mapped, `Priority "${priority}" imports as ${mapped}.`);
    if (grade === "C" && /find\s+contact\s+first/i.test(priority)) {
      flags.push(`Priority "${priority}" needs contact details found before outreach.`);
    }
  }

  const website = values.website?.trim() ?? "";
  if (NO_WEBSITE.test(website)) set("website", "", `Website "${website}" imports as blank.`);

  const splitContact = (field: "contactPhone" | "contactEmail", label: string): string[] => {
    const [first, ...rest] = (values[field] ?? "").split(";").map((part) => part.trim()).filter(Boolean);
    if (!first || rest.length === 0) return [];
    set(field, first, `Several ${label}s: the first is primary, the rest become alternate contacts.`);
    return rest;
  };
  const alternatePhones = splitContact("contactPhone", "phone number");
  const alternateEmails = splitContact("contactEmail", "email address");

  return { values, changes, flags, alternatePhones, alternateEmails };
}
