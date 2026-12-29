"use client";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useRef, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { CSV_IMPORT_FIELDS, mapCsvHeaders, parseCsv, type CsvImportField } from "@/lib/csv";
import { CSV_LIMITS } from "@/lib/validation/clients/constants";
import type {
  ImportCommitResponse,
  ImportPreviewResponse,
  ImportRowError,
} from "@/server/services/clients/import";
import type { DuplicateWarningView } from "./api";
import {
  ClientApiError,
  clientSend,
  describeClientApiError,
  duplicateWarningLabel,
  validationIssues,
} from "./api";

const FIELD_LABELS: Partial<Record<CsvImportField, string>> = {
  brandName: "Brand name (required)",
  externalLeadId: "External lead ID",
  website: "Website",
  socialLinks: "Social links",
  industry: "Industry",
  city: "City",
  source: "Lead source",
  stage: "Stage",
  priority: "Priority",
  ownerEmail: "Owner email",
  estimatedValue: "Estimated value",
  currency: "Currency",
  expectedCloseMonth: "Expected close month",
  nextAction: "Next action",
  nextActionAt: "Next action date",
  lostReason: "Lost reason",
  lostReasonDetail: "Lost reason detail",
  doNotContact: "Do not contact",
  doNotContactReason: "Do not contact reason",
  doNotContactConfirmed: "Do not contact confirmed",
  contactName: "Contact name",
  contactTitle: "Contact title",
  contactPhone: "Contact phone",
  contactEmail: "Contact email",
  services: "Services",
  serviceOtherDetail: "Other service detail",
};

function importFieldLabel(field: string): string {
  const label = FIELD_LABELS[field as CsvImportField];
  return label ? `${label} (${field})` : field;
}

export function ImportClient() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [csvText, setCsvText] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mappingDirty, setMappingDirty] = useState(false);
  const [defaultDate, setDefaultDate] = useState("");
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [previewCsv, setPreviewCsv] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [fileError, setFileError] = useState("");
  const [confirmValid, setConfirmValid] = useState(false);
  const [confirmDuplicates, setConfirmDuplicates] = useState(false);
  const [showIssuesOnly, setShowIssuesOnly] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState("");
  const [commitIssues, setCommitIssues] = useState<string[]>([]);
  const [commitResult, setCommitResult] = useState<ImportCommitResponse | null>(null);

  function resetCommittedState() {
    setPreview(null);
    setPreviewCsv("");
    setHeaders([]);
    setMapping({});
    setMappingDirty(false);
    setPreviewError("");
    setConfirmValid(false);
    setConfirmDuplicates(false);
    setShowIssuesOnly(false);
    setCommitError("");
    setCommitIssues([]);
    setCommitResult(null);
  }

  function handleCsvTextChange(value: string) {
    setCsvText(value);
    resetCommittedState();
    setFileError("");
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    setFileError("");
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > CSV_LIMITS.maxBytes) {
      setFileError(
        `CSV is too large (${file.size} bytes). Maximum allowed is ${CSV_LIMITS.maxBytes} bytes.`,
      );
      return;
    }
    try {
      const text = await file.text();
      setCsvText(text);
      setSourceName(file.name);
      resetCommittedState();
    } catch {
      setFileError("Unable to read the selected file.");
    }
  }

  async function runPreview(useExplicitMapping: boolean) {
    const csv = csvText;
    if (!csv.trim()) {
      setPreviewError("Paste CSV text or choose a CSV file first.");
      return;
    }
    setPreviewing(true);
    setPreviewError("");
    setCommitError("");
    setCommitIssues([]);
    setCommitResult(null);
    try {
      setPreview(null);
      setConfirmValid(false);
      setConfirmDuplicates(false);
      if (!useExplicitMapping) {
        const suggested = mapCsvHeaders(parseCsv(csv).records[0] ?? [], undefined, false);
        setHeaders(suggested.headers);
        setMapping(suggested.mapping);
      }
      const body: Record<string, unknown> = { csv };
      if (defaultDate) body.defaultNextActionAt = defaultDate;
      if (sourceName.trim()) body.sourceName = sourceName.trim();
      if (useExplicitMapping) {
        const explicit: Record<string, string | null> = Object.create(null);
        for (const header of headers) {
          const value = mapping[header] ?? "";
          explicit[header] = value ? value : null;
        }
        body.mapping = explicit;
      }
      const res = await clientSend<ImportPreviewResponse>(
        "/api/clients/import/preview",
        "POST",
        body,
      );
      setHeaders(res.headers);
      const nextMapping: Record<string, string> = Object.create(null);
      const resMapping = (res.mapping ?? {}) as Record<string, string>;
      for (const header of res.headers) {
        nextMapping[header] = Object.hasOwn(resMapping, header) ? resMapping[header] : "";
      }
      setMapping(nextMapping);
      setMappingDirty(false);
      setPreview(res);
      setPreviewCsv(csv);
      setConfirmValid(false);
      setConfirmDuplicates(false);
      setShowIssuesOnly(false);
    } catch (error) {
      setPreviewError(describeClientApiError(error));
    } finally {
      setPreviewing(false);
    }
  }

  async function commitImport() {
    if (!preview) return;
    setCommitting(true);
    setCommitError("");
    setCommitIssues([]);
    try {
      const body: Record<string, unknown> = {
        batchId: preview.batchId,
        csv: previewCsv,
        confirm: true,
      };
      if (preview.duplicateRowCount > 0) {
        body.confirmDuplicates = confirmDuplicates;
        body.skipDuplicates = !confirmDuplicates;
      }
      const res = await clientSend<ImportCommitResponse>(
        "/api/clients/import/commit",
        "POST",
        body,
      );
      setCommitResult(res);
    } catch (error) {
      setCommitError(describeClientApiError(error));
      setCommitIssues(error instanceof ClientApiError ? validationIssues(error.payload) : []);
    } finally {
      setCommitting(false);
    }
  }

  const rowsToShow = preview
    ? showIssuesOnly
      ? preview.rows.filter((row) => row.errors.length > 0 || row.duplicateWarnings.length > 0)
      : preview.rows
    : [];

  const commitDisabled =
    committing ||
    previewing ||
    mappingDirty ||
    !preview ||
    !confirmValid ||
    preview.validRowCount === 0;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <Link
          href="/clients"
          className="text-sm font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          ← Back to clients
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Import clients CSV</h1>
        <p className="text-sm text-muted-foreground">
          Upload or paste CSV data, adjust the column mapping, review row-level errors and
          duplicates, then confirm the import. Limit: {CSV_LIMITS.maxRows} data rows and{" "}
          {Math.round(CSV_LIMITS.maxBytes / 1024)} KiB.{" "}
          <a
            href="/api/clients/import/template"
            download
            className="font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Download CSV template
          </a>{" "}
          (header row only).
        </p>
      </div>

      <section
        aria-labelledby="import-source-heading"
        className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
      >
        <h2 id="import-source-heading" className="text-base font-semibold text-foreground">
          1. CSV source
        </h2>
        <div className="space-y-1">
          <label htmlFor="import-file" className="block text-sm font-medium text-foreground">
            CSV file
          </label>
          <Input
            ref={fileInputRef}
            id="import-file"
            type="file"
            accept=".csv,text/csv"
            disabled={previewing || committing}
            onChange={(event) => void handleFileChange(event)}
            className="block w-full text-sm text-foreground"
          />
          {fileError ? (
            <p role="alert" className="text-sm text-destructive">
              {fileError}
            </p>
          ) : null}
        </div>
        <div className="space-y-1">
          <label htmlFor="import-source-name" className="block text-sm font-medium text-foreground">
            Source name (optional)
          </label>
          <Input
            id="import-source-name"
            type="text"
            value={sourceName}
            maxLength={200}
            onChange={(event) => setSourceName(event.target.value)}
            className="min-h-9 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="import-default-date" className="block text-sm font-medium text-foreground">
            Follow-up date for rows without one (optional)
          </label>
          <Input
            id="import-default-date"
            type="date"
            value={defaultDate}
            disabled={previewing || committing}
            onChange={(event) => {
              setDefaultDate(event.target.value);
              if (preview) setMappingDirty(true);
            }}
            className="max-w-56"
          />
          <p className="text-sm text-muted-foreground">
            Open leads need a follow-up date. Dates already in the file are not changed.
          </p>
        </div>
        <div className="space-y-1">
          <label htmlFor="import-csv-text" className="block text-sm font-medium text-foreground">
            CSV content
          </label>
          <Textarea
            id="import-csv-text"
            rows={6}
            value={csvText}
            disabled={previewing || committing}
            onChange={(event) => handleCsvTextChange(event.target.value)}
            placeholder="Brand Name,Contact Name,Contact Phone,Contact Email,Next Action,Next Action At"
            className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="none"
            type="button"
            disabled={previewing || committing}
            onClick={() => void runPreview(headers.length > 0)}
            className="min-h-9 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            {previewing ? "Previewing…" : preview ? "Re-preview CSV" : "Preview CSV"}
          </Button>
          {headers.length > 0 && mappingDirty ? (
            <Button variant="outline" size="none"
              type="button"
              disabled={previewing || committing}
              onClick={() => void runPreview(true)}
              className="min-h-9 rounded-md border border-accent px-3 py-1.5 text-sm font-medium text-accent hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              Apply changes &amp; re-preview
            </Button>
          ) : null}
        </div>
        {previewError ? (
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {previewError}
          </p>
        ) : null}
      </section>

      {headers.length > 0 ? (
        <section
          aria-labelledby="import-mapping-heading"
          className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
        >
          <div className="space-y-1">
            <h2 id="import-mapping-heading" className="text-base font-semibold text-foreground">
              2. Column mapping
            </h2>
            <p className="text-sm text-muted-foreground">
              Match each CSV column to an import field. Brand name is required. Change a mapping
              and apply it to refresh the preview.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {headers.map((header) => (
              <div key={header} className="space-y-1">
                <label
                  htmlFor={`import-map-${header}`}
                  className="block text-sm font-medium text-foreground"
                >
                  {header}
                </label>
                <NativeSelect
                  id={`import-map-${header}`}
                  disabled={previewing || committing}
                  value={mapping[header] ?? ""}
                  onChange={(event) => {
                    const value = event.target.value;
                    setMapping((current) => ({ ...current, [header]: value }));
                    setMappingDirty(true);
                  }}
                  className="min-h-9 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">Keep as imported detail</option>
                  {CSV_IMPORT_FIELDS.map((field) => (
                    <option key={field} value={field}>
                      {importFieldLabel(field)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ))}
          </div>
          {mappingDirty ? (
            <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
              Import settings changed. Apply them to refresh the preview before committing.
            </p>
          ) : null}
        </section>
      ) : null}

      {preview ? (
        <section
          aria-labelledby="import-preview-heading"
          className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-5"
        >
          <div className="space-y-1">
            <h2 id="import-preview-heading" className="text-base font-semibold text-foreground">
              3. Preview and confirm
            </h2>
            <p role="status" className="text-sm text-muted-foreground">
              {preview.rowCount} {preview.rowCount === 1 ? "row" : "rows"} ({preview.skippedBlankRows}{" "}
              blank skipped) · {preview.validRowCount} valid · {preview.errorRowCount} with errors ·{" "}
              {preview.duplicateRowCount} with duplicate warnings
            </p>
          </div>

          <div className="space-y-2 rounded-md border border-border p-3">
            <label className="flex items-start gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                checked={confirmValid}
                onChange={(event) => setConfirmValid(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-border"
              />
              I have reviewed the preview and confirm importing the {preview.validRowCount} valid{" "}
              {preview.validRowCount === 1 ? "row" : "rows"}. Rows with errors are not imported. Possible duplicates are skipped unless you explicitly override the warnings.
            </label>
            {preview.duplicateRowCount > 0 ? (
              <label className="flex items-start gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={confirmDuplicates}
                  onChange={(event) => setConfirmDuplicates(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-border"
                />
                Import possible duplicates anyway (otherwise skip) — {preview.duplicateRowCount} flagged{" "}
                {preview.duplicateRowCount === 1 ? "row" : "rows"}.
              </label>
            ) : null}
          </div>

          {preview.validRowCount === 0 ? (
            <p role="alert" className="text-sm text-destructive">
              No valid rows are available to import. Fix the CSV or mapping and preview again.
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button size="none"
              type="button"
              disabled={commitDisabled}
              onClick={() => void commitImport()}
              className="min-h-9 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              {committing
                ? "Committing…"
                : commitResult || commitError
                  ? "Retry commit (same batch)"
                  : "Commit import"}
            </Button>
            <label className="inline-flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={showIssuesOnly}
                onChange={(event) => setShowIssuesOnly(event.target.checked)}
                className="h-4 w-4 rounded border-border"
              />
              Show only rows with issues
            </label>
          </div>

          {commitError ? (
            <div
              role="alert"
              className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
            >
              <p>{commitError}</p>
              {commitIssues.map((issue) => (
                <p key={issue}>{issue}</p>
              ))}
            </div>
          ) : null}

          {commitResult ? (
            <div
              role="status"
              className={`space-y-2 rounded-md border p-3 text-sm ${
                commitResult.state === "COMPLETED"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-foreground"
                  : "border-destructive/40 bg-destructive/10 text-destructive"
              }`}
            >
              <p className="font-medium">
                {commitResult.state === "COMPLETED"
                  ? `Import completed: ${commitResult.processedRows} of ${commitResult.totalRows} rows imported`
                  : `Import failed: ${commitResult.processedRows} of ${commitResult.totalRows} rows imported`}
                {commitResult.failedRows > 0 ? `, ${commitResult.failedRows} failed` : ""}
                {commitResult.skippedRows > 0 ? `, ${commitResult.skippedRows} duplicates skipped` : ""}.
                {commitResult.retried ? " (Existing batch result returned — retry was idempotent.)" : ""}
              </p>
              {commitResult.importedClientIds.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {commitResult.importedClientIds.slice(0, 10).map((clientId, index) => (
                    <Link
                      key={clientId}
                      href={`/clients/${clientId}`}
                      className="text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Imported client {index + 1}
                    </Link>
                  ))}
                  {commitResult.importedClientIds.length > 10 ? (
                    <span className="text-xs text-muted-foreground">
                      +{commitResult.importedClientIds.length - 10} more
                    </span>
                  ) : null}
                </div>
              ) : null}
              {commitResult.errors.length > 0 ? (
                <ul className="space-y-1 text-xs">
                  {commitResult.errors.map((error, index) => (
                    <li key={`${error.rowNumber}-${error.field}-${index}`}>
                      Row {error.rowNumber} · {error.field}: {error.message}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap gap-3 pt-1">
                <Link
                  href="/clients"
                  className="text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  View clients
                </Link>
              </div>
            </div>
          ) : null}

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-foreground">
              Rows ({rowsToShow.length} of {preview.rows.length} shown)
            </h3>
            {rowsToShow.length === 0 ? (
              <p className="text-sm text-muted-foreground">No rows match this filter.</p>
            ) : (
              <ul className="space-y-2">
                {rowsToShow.map((row) => {
                  const values = Object.entries({ ...row.importedDetails, ...row.values }).filter(
                    ([, value]) => typeof value === "string" && value.trim() !== "",
                  ) as Array<[string, string]>;
                  return (
                    <li
                      key={row.rowNumber}
                      className="space-y-2 rounded-md border border-border p-3 text-sm"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">Row {row.rowNumber}</span>
                        {row.errors.length > 0 ? (
                          <span className="rounded-full border border-destructive/50 bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive">
                            {row.errors.length} {row.errors.length === 1 ? "error" : "errors"}
                          </span>
                        ) : (
                          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            Valid
                          </span>
                        )}
                        {row.flags?.length ? (
                          <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            Flag{row.flags.length > 1 ? "s" : ""}
                          </span>
                        ) : null}
                        {row.duplicateWarnings.length > 0 ? (
                          <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            {row.duplicateWarnings.length} duplicate{" "}
                            {row.duplicateWarnings.length === 1 ? "warning" : "warnings"}
                          </span>
                        ) : null}
                      </div>
                      {values.length > 0 ? (
                        <dl className="grid gap-x-3 gap-y-1 text-xs sm:grid-cols-2">
                          {values.map(([field, value]) => (
                            <div key={field} className="break-words">
                              <dt className="inline font-medium text-foreground">
                                {importFieldLabel(field)}:{" "}
                              </dt>
                              <dd className="inline text-muted-foreground">{value}</dd>
                            </div>
                          ))}
                        </dl>
                      ) : null}
                      {row.notes?.length ? (
                        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                          {row.notes.map((note) => (
                            <li key={note}>{note}</li>
                          ))}
                        </ul>
                      ) : null}
                      {row.flags?.length ? (
                        <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-700 dark:text-amber-300">
                          {row.flags.map((flag) => (
                            <li key={flag}>{flag}</li>
                          ))}
                        </ul>
                      ) : null}
                      {row.errors.length > 0 ? (
                        <ul className="list-disc space-y-0.5 pl-5 text-xs text-destructive">
                          {row.errors.map((error: ImportRowError, index: number) => (
                            <li key={`${error.field}-${error.code}-${index}`}>
                              {error.field}: {error.message}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {row.duplicateWarnings.length > 0 ? (
                        <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-700 dark:text-amber-300">
                          {(row.duplicateWarnings as DuplicateWarningView[]).map(
                            (warning, index) => (
                              <li key={`${warning.type}-${warning.normalizedValue}-${index}`}>
                                {duplicateWarningLabel(warning)}
                              </li>
                            ),
                          )}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
