import {
  applyCsvMapping,
  isBlankCsvRecord,
  mapCsvHeaders,
  normalizeImportDate,
  normalizeLeadSheetValues,
  parseCsv,
  CsvParseError,
  type CsvHeaderMapping,
  type CsvImportField,
} from "@/lib/csv";
import {
  DEFAULT_OWNER_EMAIL,
  DEFAULT_TIMEZONE,
  SERVICE_KEYS,
  createClientSchema,
  normalizeBrandName,
  normalizeEmail,
  normalizePhone,
  phoneDuplicateVariants,
  type CreateClientInput,
  type ServiceKey,
} from "@/lib/validation/clients";
import { ClientServiceError } from "./errors";
import {
  createClientWithinTransaction,
  ensureServiceCatalog,
  findDuplicateWarnings,
  getCreateClientRuleIssues,
  type ClientActor,
  type ClientsDb,
  type DuplicateWarning,
} from "./index";

export type ImportRowError = {
  rowNumber: number;
  field: string;
  code: string;
  message: string;
};

export type ImportPreviewRow = {
  rowNumber: number;
  values: Partial<Record<CsvImportField, string>>;
  errors: ImportRowError[];
  flags?: string[];
  duplicateWarnings: DuplicateWarning[];
  valid: boolean;
  notes?: string[];
  importedDetails?: Record<string, string>;
};

export type ImportPreviewResponse = {
  batchId: string;
  sourceName: string | null;
  headers: string[];
  mapping: CsvHeaderMapping;
  rowCount: number;
  skippedBlankRows: number;
  validRowCount: number;
  errorRowCount: number;
  duplicateRowCount: number;
  rows: ImportPreviewRow[];
};

export type ImportCommitResponse = {
  batchId: string;
  state: "COMPLETED" | "FAILED";
  totalRows: number;
  processedRows: number;
  failedRows: number;
  skippedRows: number;
  importedClientIds: string[];
  errors: ImportRowError[];
  duplicateWarnings: DuplicateWarning[];
  retried: boolean;
};

type ImportBatchStoredMetadata = {
  checksum?: string;
  headers?: string[];
  mapping?: CsvHeaderMapping;
  defaultNextActionAt?: string;
  rowCount?: number;
  importResult?: {
    state?: "COMPLETED" | "FAILED";
    processedRows?: number;
    failedRows?: number;
    skippedRows?: number;
    clientIds?: string[];
  };
};

type ActiveAdmin = { id: string; email: string; name: string };

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function loadActiveAdmins(db: ClientsDb): Promise<ActiveAdmin[]> {
  const rows = (await db.user.findMany({
    where: { state: "ACTIVE", role: "ADMIN" },
    select: { id: true, email: true, name: true },
    take: 200,
  })) as ActiveAdmin[];
  return rows;
}

function defaultOwnerFrom(admins: ActiveAdmin[]): ActiveAdmin | null {
  const wanted = DEFAULT_OWNER_EMAIL.toLowerCase();
  return admins.find((admin) => admin.email.toLowerCase() === wanted) ?? null;
}

function parseBooleanCell(
  raw: string | undefined,
  field: string,
  rowNumber: number,
  errors: ImportRowError[],
): boolean | undefined {
  if (raw === undefined || raw === "") return undefined;
  const normalized = raw.trim().toLowerCase();
  if (["true", "yes", "1", "y"].includes(normalized)) return true;
  if (["false", "no", "0", "n"].includes(normalized)) return false;
  errors.push({
    rowNumber,
    field,
    code: "INVALID_BOOLEAN",
    message: `${field} must be true or false.`,
  });
  return undefined;
}

function splitListCell(raw: string): string[] {
  return raw
    .split(/[|;\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function buildClientPayloadFromFields(
  rawFields: Partial<Record<CsvImportField, string>>,
  rowNumber: number,
  admins: ActiveAdmin[],
  now: Date,
  validationDb: ClientsDb | null,
): { input?: CreateClientInput; errors: ImportRowError[] } {
  const { values: fields, alternatePhones, alternateEmails } = normalizeLeadSheetValues(rawFields);
  const errors: ImportRowError[] = [];
  if ((fields.externalLeadId?.length ?? 0) > 191) errors.push({ rowNumber, field: "externalLeadId", code: "VALUE_TOO_LONG", message: "External lead ID exceeds 191 characters." });
  const payload: Record<string, unknown> = {};

  const brandName = fields.brandName?.trim() ?? "";
  if (!brandName) {
    errors.push({
      rowNumber,
      field: "brandName",
      code: "BRAND_NAME_REQUIRED",
      message: "Brand name is required.",
    });
  } else {
    payload.brandName = brandName;
  }

  const optionalText: Array<[CsvImportField, string, number]> = [
    ["website", "website", 500],
    ["industry", "industry", 120],
    ["city", "city", 120],
    ["source", "source", 120],
    ["estimatedValue", "estimatedValue", 40],
    ["expectedCloseMonth", "expectedCloseMonth", 7],
    ["nextAction", "nextAction", 2000],
    ["nextActionAt", "nextActionAt", 40],
    ["lostReasonDetail", "lostReasonDetail", 2000],
    ["doNotContactReason", "doNotContactReason", 1000],
  ];
  for (const [field, key, max] of optionalText) {
    const raw = fields[field]?.trim();
    if (!raw) continue;
    if (raw.length > max) {
      errors.push({
        rowNumber,
        field,
        code: "VALUE_TOO_LONG",
        message: `${field} exceeds ${max} characters.`,
      });
      continue;
    }
    payload[key] = field === "nextActionAt" ? normalizeImportDate(raw) : raw;
  }

  if (fields.socialLinks?.trim()) {
    const urls = splitListCell(fields.socialLinks);
    if (urls.length > 20) {
      errors.push({
        rowNumber,
        field: "socialLinks",
        code: "TOO_MANY_SOCIAL_LINKS",
        message: "Provide at most 20 social links.",
      });
    } else if (urls.length > 0) {
      payload.socialLinks = urls.map((url, index) => ({ label: `Link ${index + 1}`, url }));
    }
  }

  if (fields.currency?.trim()) payload.currency = fields.currency.trim();
  if (fields.stage?.trim()) payload.stage = fields.stage.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (fields.priority?.trim()) payload.priority = fields.priority.trim().toUpperCase();
  if (fields.lostReason?.trim()) payload.lostReason = fields.lostReason.trim().toUpperCase();

  const doNotContact = parseBooleanCell(
    fields.doNotContact,
    "doNotContact",
    rowNumber,
    errors,
  );
  if (doNotContact !== undefined) payload.doNotContact = doNotContact;
  const doNotContactConfirmed = parseBooleanCell(
    fields.doNotContactConfirmed,
    "doNotContactConfirmed",
    rowNumber,
    errors,
  );
  if (doNotContactConfirmed !== undefined) payload.doNotContactConfirmed = doNotContactConfirmed;

  if (fields.ownerEmail?.trim()) {
    const email = normalizeEmail(fields.ownerEmail);
    const owner = admins.find((admin) => admin.email.toLowerCase() === email);
    if (!owner) {
      errors.push({
        rowNumber,
        field: "ownerEmail",
        code: "INVALID_OWNER",
        message: "Owner must be an active admin member.",
      });
    } else {
      payload.ownerId = owner.id;
    }
  } else if (!defaultOwnerFrom(admins)) {
    errors.push({
      rowNumber,
      field: "ownerEmail",
      code: "ACTIVE_OWNER_REQUIRED",
      message: "An active owner is required because the default owner is unavailable.",
    });
  }

  if (fields.services?.trim() || fields.serviceOtherDetail?.trim()) {
    const rawKeys = splitListCell(fields.services ?? "").map((key) => key.toLowerCase());
    const otherDetail = fields.serviceOtherDetail?.trim() ?? "";
    const seen = new Set<string>();
    const selections: Array<{ key: ServiceKey; otherDetail?: string | null }> = [];
    for (const key of rawKeys) {
      if (!(SERVICE_KEYS as readonly string[]).includes(key)) {
        errors.push({
          rowNumber,
          field: "services",
          code: "INVALID_SERVICE_KEY",
          message: "Unknown service selection.",
        });
        continue;
      }
      if (seen.has(key)) {
        errors.push({
          rowNumber,
          field: "services",
          code: "DUPLICATE_SERVICE",
          message: "Each service may be selected only once.",
        });
        continue;
      }
      seen.add(key);
      if (key === "other") {
        if (!otherDetail) {
          errors.push({
            rowNumber,
            field: "serviceOtherDetail",
            code: "SERVICE_OTHER_DETAIL_REQUIRED",
            message: "Other detail is required when Other service is selected.",
          });
        } else {
          selections.push({ key: "other", otherDetail });
        }
      } else {
        selections.push({ key: key as ServiceKey, otherDetail: null });
      }
    }
    if (otherDetail && !seen.has("other")) {
      errors.push({
        rowNumber,
        field: "serviceOtherDetail",
        code: "SERVICE_OTHER_DETAIL_NOT_ALLOWED",
        message: "Other detail is only valid for the Other service.",
      });
    }
    if (selections.length > 0) payload.services = selections;
  }

  const contactName = fields.contactName?.trim() || (fields.contactPhone?.trim() || fields.contactEmail?.trim() ? brandName : "");
  const contactTitle = fields.contactTitle?.trim() ?? "";
  const contactPhone = fields.contactPhone?.trim() ?? "";
  const contactEmail = fields.contactEmail?.trim() ?? "";
  if (contactName || contactTitle || contactPhone || contactEmail) {
    if (!contactName) {
      errors.push({
        rowNumber,
        field: "contactName",
        code: "CONTACT_NAME_REQUIRED",
        message: "Contact name is required when contact fields are provided.",
      });
    } else {
      payload.contacts = [
        {
          name: contactName,
          ...(contactTitle ? { title: contactTitle } : {}),
          ...(contactPhone ? { phone: contactPhone } : {}),
          ...(contactEmail ? { email: contactEmail } : {}),
          isPrimary: true,
        },
        ...Array.from({ length: Math.max(alternatePhones.length, alternateEmails.length) }, (_, i) => ({
          name: `${contactName.slice(0, 180)} (alternate ${i + 1})`,
          ...(alternatePhones[i] ? { phone: alternatePhones[i] } : {}),
          ...(alternateEmails[i] ? { email: alternateEmails[i] } : {}),
          isPrimary: false,
        })),
      ];
    }
  }

  {
    const parsed = createClientSchema.safeParse(payload);
    if (!parsed.success) {
      const coveredFields = new Set(errors.map((error) => error.field));
      for (const issue of parsed.error.issues) {
        const path = issue.path.map(String);
        const field = path[0] === "contacts" && path.length > 1 ? `contact${path[path.length - 1] === "email" ? "Email" : path[path.length - 1] === "phone" ? "Phone" : path[path.length - 1] === "title" ? "Title" : "Name"}` : (path[0] ?? "row");
        if (coveredFields.has(field)) continue;
        errors.push({
          rowNumber,
          field,
          code: "INVALID_FIELD",
          message: issue.message,
        });
      }
    } else {
      for (const issue of getCreateClientRuleIssues(parsed.data, now)) {
        errors.push({
          rowNumber,
          field: issue.field,
          code: issue.code,
          message: issue.message,
        });
      }
      // Keep the validationDb parameter meaningful for callers that resolve owner
      // rows lazily (owner resolution already used the admin list above).
      void validationDb;
      return errors.length > 0 ? { errors } : { input: parsed.data, errors };
    }
  }

  // Keep the validationDb parameter meaningful for callers that resolve owner
  // rows lazily (owner resolution already used the admin list above).
  void validationDb;
  return { errors };
}

async function computeRowDuplicates(
  db: ClientsDb,
  input: CreateClientInput,
  rowNumber: number,
  batchSeen: {
    brand: Map<string, number>;
    phone: Map<string, number>;
    email: Map<string, number>;
  },
): Promise<DuplicateWarning[]> {
  const brandNormalized = normalizeBrandName(input.brandName);
  const phones = (input.contacts ?? [])
    .map((contact) => (contact.phone ? normalizePhone(contact.phone) : ""))
    .filter(Boolean);
  const emails = (input.contacts ?? [])
    .map((contact) => (contact.email ? normalizeEmail(contact.email) : ""))
    .filter(Boolean);

  const warnings = await findDuplicateWarnings(db, {
    brandNormalized,
    phones,
    emails,
  });

  const addBatchWarning = (
    type: DuplicateWarning["type"],
    normalizedValue: string,
    priorRow: number | undefined,
  ) => {
    if (priorRow === undefined) return;
    if (
      warnings.some(
        (warning) => warning.type === type && warning.normalizedValue === normalizedValue,
      )
    ) {
      return;
    }
    warnings.push({
      type,
      normalizedValue,
      clientId: "",
      clientCode: "",
      brandName: `Row ${priorRow}`,
      sourceRowNumber: priorRow,
    });
  };

  addBatchWarning("brand", brandNormalized, batchSeen.brand.get(brandNormalized));
  for (const phone of phones) addBatchWarning("phone", phone, phoneDuplicateVariants(phone).map((variant) => batchSeen.phone.get(variant)).find((row) => row !== undefined));
  for (const email of emails) addBatchWarning("email", email, batchSeen.email.get(email));

  if (!batchSeen.brand.has(brandNormalized)) batchSeen.brand.set(brandNormalized, rowNumber);
  for (const phone of phones) if (!batchSeen.phone.has(phone)) batchSeen.phone.set(phone, rowNumber);
  for (const email of emails) if (!batchSeen.email.has(email)) batchSeen.email.set(email, rowNumber);

  return warnings;
}

type ParsedImport = {
  headers: string[];
  mapping: CsvHeaderMapping;
  rows: Array<ImportPreviewRow>;
  skippedBlankRows: number;
};

async function parseAndValidateImport(
  db: ClientsDb,
  csv: string,
  mappingInput: Record<string, string | null> | undefined,
  now: Date,
  defaultNextActionAt?: string,
): Promise<ParsedImport> {
  let parsedCsv: ReturnType<typeof parseCsv>;
  try {
    parsedCsv = parseCsv(csv);
  } catch (error) {
    if (error instanceof CsvParseError) {
      throw new ClientServiceError(400, error.code, error.message);
    }
    throw error;
  }
  let headers: string[];
  let mapping: CsvHeaderMapping;
  try {
    const mapped = mapCsvHeaders(parsedCsv.records[0] ?? [], mappingInput);
    headers = mapped.headers;
    mapping = mapped.mapping;
  } catch (error) {
    if (error instanceof CsvParseError) {
      throw new ClientServiceError(400, error.code, error.message);
    }
    throw error;
  }

  const admins = await loadActiveAdmins(db);
  const batchSeen = {
    brand: new Map<string, number>(),
    phone: new Map<string, number>(),
    email: new Map<string, number>(),
  };
  const externalIds = new Set<string>();
  const rows: ImportPreviewRow[] = [];
  let skippedBlankRows = 0;

  const dataRecords = parsedCsv.records.slice(1);
  for (let index = 0; index < dataRecords.length; index += 1) {
    const record = dataRecords[index]!;
    const rowNumber = index + 2;
    if (isBlankCsvRecord(record)) {
      skippedBlankRows += 1;
      continue;
    }
    const values = applyCsvMapping(headers, record, mapping);
    const { changes, flags } = normalizeLeadSheetValues(values);
    const notes = changes.map((change) => change.note);
    if (defaultNextActionAt && !values.nextActionAt?.trim()) {
      values.nextActionAt = defaultNextActionAt;
      notes.push(`No follow-up date in the file: using ${defaultNextActionAt}.`);
    }
    const importedDetails = Object.fromEntries(headers.flatMap((header, i) => !Object.hasOwn(mapping, header) && record[i]?.trim() ? [[header, record[i].trim()]] : []));
    // Keep the original text of every converted cell alongside the unmapped columns.
    for (const header of headers) {
      const field = Object.hasOwn(mapping, header) ? mapping[header] : undefined;
      const original = record[headers.indexOf(header)]?.trim();
      if (original && changes.some((change) => change.field === field)) importedDetails[header] = original;
    }
    let widthError: ImportRowError | undefined;
    if (record.length !== headers.length) {
      widthError = { rowNumber, field: "row", code: "CSV_COLUMN_COUNT", message: `Expected ${headers.length} columns; found ${record.length}.` };
    }
    const { input, errors } = buildClientPayloadFromFields(
      values,
      rowNumber,
      admins,
      now,
      db,
    );
    if (widthError) errors.unshift(widthError);
    const externalId = values.externalLeadId?.trim();
    const duplicateInFile = externalId ? externalIds.has(externalId.toLowerCase()) : false;
    const duplicateInWorkspace = externalId && !duplicateInFile
      ? Boolean(await db.client.findUnique({ where: { externalLeadId: externalId }, select: { id: true } }))
      : false;
    if (externalId && (duplicateInFile || duplicateInWorkspace)) {
      errors.push({ rowNumber, field: "externalLeadId", code: "DUPLICATE_EXTERNAL_ID", message: "External lead ID already exists in this file or workspace." });
    }
    if (externalId && !duplicateInFile && !duplicateInWorkspace) externalIds.add(externalId.toLowerCase());
    let duplicateWarnings: DuplicateWarning[] = [];
    if (input && errors.length === 0) {
      duplicateWarnings = await computeRowDuplicates(db, input, rowNumber, batchSeen);
    }
    rows.push({
      rowNumber,
      values,
      importedDetails,
      notes,
      flags,
      errors,
      duplicateWarnings,
      valid: errors.length === 0,
    });
  }

  return { headers, mapping, rows, skippedBlankRows };
}

export async function previewClientImport(
  db: ClientsDb,
  actor: ClientActor,
  input: {
    csv: string;
    sourceName?: string;
    mapping?: Record<string, string | null>;
    defaultNextActionAt?: string;
  },
  options: { now?: Date } = {},
): Promise<ImportPreviewResponse> {
  const now = options.now ?? new Date();
  const today = now.toLocaleDateString("en-CA", { timeZone: DEFAULT_TIMEZONE });
  if (input.defaultNextActionAt && input.defaultNextActionAt < today) {
    throw new ClientServiceError(400, "DEFAULT_DATE_PAST", "The follow-up date for blank rows cannot be in the past.");
  }
  const parsed = await parseAndValidateImport(db, input.csv, input.mapping, now, input.defaultNextActionAt);
  const checksum = await sha256Hex(input.csv);
  const sourceName = input.sourceName?.trim() || null;
  const metadata: ImportBatchStoredMetadata = {
    checksum,
    headers: parsed.headers,
    mapping: parsed.mapping,
    rowCount: parsed.rows.length,
    ...(input.defaultNextActionAt ? { defaultNextActionAt: input.defaultNextActionAt } : {}),
  };
  const batch = await db.importBatch.create({
    data: {
      actorId: actor.userId,
      sourceName,
      sourceMetadata: metadata,
      state: "PENDING",
      totalRows: parsed.rows.length,
      processedRows: 0,
      failedRows: 0,
    },
    select: { id: true },
  });

  return {
    batchId: batch.id as string,
    sourceName,
    headers: parsed.headers,
    mapping: parsed.mapping,
    rowCount: parsed.rows.length,
    skippedBlankRows: parsed.skippedBlankRows,
    validRowCount: parsed.rows.filter((row) => row.valid).length,
    errorRowCount: parsed.rows.filter((row) => row.errors.length > 0).length,
    duplicateRowCount: parsed.rows.filter((row) => row.duplicateWarnings.length > 0).length,
    rows: parsed.rows,
  };
}

function storedResult(batch: {
  id: string;
  state: string;
  totalRows: number;
  processedRows: number;
  failedRows: number;
  errors: unknown;
  sourceMetadata: unknown;
}, retried: boolean): ImportCommitResponse {
  const metadata = (batch.sourceMetadata ?? {}) as ImportBatchStoredMetadata;
  const result = metadata.importResult ?? {};
  return {
    batchId: batch.id,
    state: batch.state === "COMPLETED" ? "COMPLETED" : "FAILED",
    totalRows: batch.totalRows,
    processedRows: batch.processedRows,
    failedRows: batch.failedRows,
    skippedRows: result.skippedRows ?? 0,
    importedClientIds: result.clientIds ?? [],
    errors: Array.isArray(batch.errors) ? (batch.errors as ImportRowError[]) : [],
    duplicateWarnings: [],
    retried,
  };
}

export async function commitClientImport(
  db: ClientsDb,
  actor: ClientActor,
  input: {
    batchId: string;
    csv: string;
    confirm: true;
    confirmDuplicates?: boolean;
    skipDuplicates?: boolean;
  },
  options: { now?: Date } = {},
): Promise<ImportCommitResponse> {
  const now = options.now ?? new Date();

  return db.$transaction(async (tx: ClientsDb) => {
    // Serialize import commits before duplicate queries take their snapshot.
    await tx.$executeRaw`INSERT INTO ClientCodeSequence (id, lastValue, updatedAt) VALUES ('client', 0, CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE id = id`;
    const locked = await tx.$queryRaw`
      SELECT id FROM ImportBatch WHERE id = ${input.batchId} AND actorId = ${actor.userId} FOR UPDATE
    `;
    if (!Array.isArray(locked) || locked.length === 0) {
      throw new ClientServiceError(404, "NOT_FOUND", "Import batch not found.");
    }
    const batch = (await tx.importBatch.findFirst({
      where: { id: input.batchId, actorId: actor.userId },
    })) as {
      id: string;
      state: string;
      totalRows: number;
      processedRows: number;
      failedRows: number;
      errors: unknown;
      sourceMetadata: unknown;
    } | null;
    if (!batch) {
      throw new ClientServiceError(404, "NOT_FOUND", "Import batch not found.");
    }
    if (batch.state === "COMPLETED" || batch.state === "FAILED") {
      return storedResult(batch, true);
    }
    if (batch.state === "PROCESSING") {
      throw new ClientServiceError(
        409,
        "IMPORT_IN_PROGRESS",
        "This import batch is already being processed.",
      );
    }

    const metadata = (batch.sourceMetadata ?? {}) as ImportBatchStoredMetadata;
    const checksum = await sha256Hex(input.csv);
    if (!metadata.checksum || metadata.checksum !== checksum) {
      throw new ClientServiceError(
        400,
        "IMPORT_BATCH_MISMATCH",
        "CSV content does not match the previewed batch.",
      );
    }

    const parsed = await parseAndValidateImport(
      tx,
      input.csv,
      metadata.mapping as Record<string, string | null>,
      now,
      metadata.defaultNextActionAt,
    );

    const errors: ImportRowError[] = [];
    const validRows: Array<{ rowNumber: number; input: CreateClientInput; externalLeadId?: string; importedDetails?: Record<string, string> }> = [];
    const unconfirmedDuplicates: DuplicateWarning[] = [];
    let skippedRows = 0;
    const admins = await loadActiveAdmins(tx);

    // Two-pass inside the transaction: first revalidate and collect warnings so
    // an unconfirmed duplicate aborts the whole batch before any writes.
    for (const row of parsed.rows) {
      if (row.errors.length > 0) {
        errors.push(...row.errors);
        continue;
      }
      if (row.duplicateWarnings.length > 0 && input.skipDuplicates) {
        skippedRows += 1;
        errors.push({ rowNumber: row.rowNumber, field: "row", code: "DUPLICATE_SKIPPED", message: "Skipped possible duplicate." });
        continue;
      }
      if (row.duplicateWarnings.length > 0 && input.confirmDuplicates !== true) {
        unconfirmedDuplicates.push(...row.duplicateWarnings);
        continue;
      }
      const values = row.values;
      const rebuilt = buildClientPayloadFromFields(values, row.rowNumber, admins, now, tx);
      if (!rebuilt.input) {
        errors.push(...rebuilt.errors);
        continue;
      }
      validRows.push({ rowNumber: row.rowNumber, input: rebuilt.input, externalLeadId: row.values.externalLeadId, importedDetails: row.importedDetails });
    }

    if (unconfirmedDuplicates.length > 0) {
      throw new ClientServiceError(
        409,
        "DUPLICATE_WARNING",
        "Possible duplicate clients found. Confirm explicitly to continue.",
        { duplicateWarnings: unconfirmedDuplicates },
      );
    }

    const importedIds: string[] = [];
    if (validRows.length > 0) {
      await ensureServiceCatalog(tx);
      for (const row of validRows) {
        const clientId = await createClientWithinTransaction(
          tx,
          actor,
          { ...row.input, confirmDuplicate: input.confirmDuplicates === true },
          { now },
        );
        await tx.client.update({ where: { id: clientId }, data: { externalLeadId: row.externalLeadId || null, importedDetails: row.importedDetails ?? {} } });
        importedIds.push(clientId);
      }
    }

    const state: "COMPLETED" | "FAILED" = importedIds.length > 0 || skippedRows > 0 ? "COMPLETED" : "FAILED";
    const failedRows = parsed.rows.length - importedIds.length - skippedRows;
    const nextMetadata: ImportBatchStoredMetadata = {
      ...metadata,
      importResult: {
        state,
        processedRows: importedIds.length,
        failedRows,
        skippedRows,
        clientIds: importedIds,
      },
    };
    await tx.importBatch.update({
      where: { id: batch.id },
      data: {
        state,
        processedRows: importedIds.length,
        failedRows,
        errors,
        sourceMetadata: nextMetadata,
        completedAt: now,
      },
    });
    await tx.activityLog.create({
      data: {
        actorId: actor.userId,
        entityType: "ImportBatch",
        entityId: batch.id,
        action: "clients.imported",
        metadata: {
          batchId: batch.id,
          state,
          totalRows: parsed.rows.length,
          processedRows: importedIds.length,
          failedRows,
          skippedRows,
        },
      },
    });

    return {
      batchId: batch.id,
      state,
      totalRows: parsed.rows.length,
      processedRows: importedIds.length,
      failedRows,
      skippedRows,
      importedClientIds: importedIds,
      errors,
      duplicateWarnings: [],
      retried: false,
    };
  }, { maxWait: 10000, timeout: 60000 });
}
