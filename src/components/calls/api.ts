export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload: unknown;
  constructor(status: number, code: string, message: string, payload?: unknown) {
    super(message);
    this.name = "ApiError";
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

export async function apiGet<T>(url: string, signal?: AbortSignal): Promise<T> {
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
    throw new ApiError(
      response.status,
      typeof (payload as { code?: unknown } | null)?.code === "string"
        ? ((payload as { code: string }).code)
        : "REQUEST_FAILED",
      errorMessageFrom(payload, "Unable to complete the request."),
      payload,
    );
  }
  return payload as T;
}

export async function apiMutation<T>(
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
    throw new ApiError(
      response.status,
      typeof (payload as { code?: unknown } | null)?.code === "string"
        ? ((payload as { code: string }).code)
        : "REQUEST_FAILED",
      errorMessageFrom(payload, "Unable to complete the request."),
      payload,
    );
  }
  return payload as T;
}

export function describeApiError(error: unknown): string {
  if (error instanceof ApiError) {
    const issues = validationIssues(error.payload);
    if (issues.length > 0) return `${error.message} ${issues.join(" ")}`;
    return error.message;
  }
  if (error instanceof Error && error.message) return error.message;
  return "Unable to complete the request. Please try again.";
}
