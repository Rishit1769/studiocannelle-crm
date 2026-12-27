export class ClientApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload: unknown;
  constructor(status: number, code: string, message: string, payload?: unknown) {
    super(message);
    this.name = "ClientApiError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

function errorMessageFrom(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    if (typeof record.error === "string" && record.error) return record.error;
  }
  return fallback;
}

export function validationIssues(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const record = payload as { issues?: unknown };
  if (!Array.isArray(record.issues)) return [];
  return record.issues
    .map((issue) => {
      if (!issue || typeof issue !== "object") return "";
      const entry = issue as { path?: unknown; message?: unknown };
      const path = typeof entry.path === "string" && entry.path ? `${entry.path}: ` : "";
      return typeof entry.message === "string" ? `${path}${entry.message}` : "";
    })
    .filter(Boolean);
}

export async function clientGet<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new ClientApiError(
      response.status,
      typeof (payload as { code?: unknown } | null)?.code === "string"
        ? (payload as { code: string }).code
        : "REQUEST_FAILED",
      errorMessageFrom(payload, "Unable to complete the request."),
      payload,
    );
  }
  return payload as T;
}

export async function clientSend<T>(
  url: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<T> {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body ?? {}),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new ClientApiError(
      response.status,
      typeof (payload as { code?: unknown } | null)?.code === "string"
        ? (payload as { code: string }).code
        : "REQUEST_FAILED",
      errorMessageFrom(payload, "Unable to complete the request."),
      payload,
    );
  }
  return payload as T;
}

export function describeClientApiError(error: unknown): string {
  if (error instanceof ClientApiError) {
    const issues = validationIssues(error.payload);
    if (issues.length > 0) return `${error.message} ${issues.join(" ")}`;
    return error.message;
  }
  if (error instanceof Error && error.message) return error.message;
  return "Unable to complete the request. Please try again.";
}

export function isDuplicateWarningError(error: unknown): boolean {
  return error instanceof ClientApiError && error.code === "DUPLICATE_WARNING";
}

export function isStaleVersionError(error: unknown): boolean {
  return error instanceof ClientApiError && error.code === "STALE_VERSION";
}

export function staleCurrentVersion(error: unknown): number | null {
  if (!(error instanceof ClientApiError)) return null;
  if (!error.payload || typeof error.payload !== "object") return null;
  const value = (error.payload as { currentVersion?: unknown }).currentVersion;
  return typeof value === "number" ? value : null;
}

export type DuplicateWarningView = {
  type: "brand" | "phone" | "email";
  normalizedValue: string;
  clientId?: string;
  clientCode?: string;
  brandName?: string;
  sourceRowNumber?: number;
};

export function duplicateWarningsFromError(error: unknown): DuplicateWarningView[] {
  if (!(error instanceof ClientApiError)) return [];
  if (!error.payload || typeof error.payload !== "object") return [];
  const raw = (error.payload as { duplicateWarnings?: unknown }).duplicateWarnings;
  if (!Array.isArray(raw)) return [];
  const warnings: DuplicateWarningView[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const type = record.type;
    if (type !== "brand" && type !== "phone" && type !== "email") continue;
    warnings.push({
      type,
      normalizedValue: typeof record.normalizedValue === "string" ? record.normalizedValue : "",
      ...(typeof record.clientId === "string" && record.clientId
        ? { clientId: record.clientId }
        : {}),
      ...(typeof record.clientCode === "string" ? { clientCode: record.clientCode } : {}),
      ...(typeof record.brandName === "string" ? { brandName: record.brandName } : {}),
      ...(typeof record.sourceRowNumber === "number"
        ? { sourceRowNumber: record.sourceRowNumber }
        : {}),
    });
  }
  return warnings;
}

export function duplicateWarningLabel(warning: DuplicateWarningView): string {
  const kind = warning.type === "brand" ? "Brand" : warning.type === "phone" ? "Phone" : "Email";
  if (warning.sourceRowNumber) {
    return `${kind} match with CSV row ${warning.sourceRowNumber} (${warning.normalizedValue})`;
  }
  const name = warning.brandName || "Existing client";
  const code = warning.clientCode ? ` (${warning.clientCode})` : "";
  return `${kind} match: ${name}${code}${warning.normalizedValue ? ` — ${warning.normalizedValue}` : ""}`;
}
