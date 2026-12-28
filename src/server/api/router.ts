import { ZodError } from "zod";
import { jsonNoStore, rejectUnsafeMutation } from "@/server/auth/http";
import { PermissionError, requireRequestAdmin } from "@/server/permissions";
import { notifyCallInvalidation } from "@/server/realtime/notify";
import { ClientServiceError } from "@/server/services/clients/errors";
import { WorkError, type Actor, type WorkDb } from "@/server/services/work/common";
import { StorageUnavailableError } from "@/server/storage/r2";

export type RouteContext = {
  db: WorkDb;
  actor: Actor;
  params: string[];
  query: URLSearchParams;
  body: unknown;
  request: Request;
};

/** `"METHOD a/:/b"` where each `:` captures one path segment. */
export type Routes = Record<string, (context: RouteContext) => Promise<unknown>>;

export function errorResponse(error: unknown): Response {
  if (error instanceof PermissionError) {
    return jsonNoStore(
      { error: error.message, code: error.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN" },
      { status: error.status },
    );
  }
  if (error instanceof WorkError || error instanceof ClientServiceError) {
    return jsonNoStore({ error: error.message, code: error.code, ...(error.details ?? {}) }, { status: error.status });
  }
  if (error instanceof StorageUnavailableError) {
    return jsonNoStore({ error: error.message, code: error.code }, { status: 503 });
  }
  if (error instanceof ZodError) {
    return jsonNoStore(
      {
        error: "Validation failed.",
        code: "INVALID_INPUT",
        issues: error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      },
      { status: 400 },
    );
  }
  console.error(JSON.stringify({ level: "error", at: "api", name: error instanceof Error ? error.name : "unknown" }));
  return jsonNoStore({ error: "Unable to complete the request.", code: "INTERNAL_ERROR" }, { status: 500 });
}

export function matchRoute(routes: Routes, method: string, segments: string[]) {
  for (const [key, handler] of Object.entries(routes)) {
    const [routeMethod, pattern] = key.split(" ") as [string, string];
    const parts = pattern.split("/");
    if (routeMethod !== method || parts.length !== segments.length) continue;
    if (parts.every((part, i) => part === ":" || part === segments[i])) {
      return { handler, params: segments.filter((_, i) => parts[i] === ":") };
    }
  }
  return null;
}

/**
 * Shared entry point: same-origin JSON for mutations, a fresh database-backed
 * session on every request, no-store responses and a post-commit invalidation.
 */
export async function dispatch(routes: Routes, request: Request, segments: string[]): Promise<Response> {
  const mutation = request.method !== "GET";
  if (mutation) {
    const rejected = rejectUnsafeMutation(request);
    if (rejected) return rejected;
  }
  try {
    const { session, prisma } = await requireRequestAdmin(request);
    const match = matchRoute(routes, request.method, segments);
    if (!match) return jsonNoStore({ error: "Not found.", code: "NOT_FOUND" }, { status: 404 });
    let body: unknown = {};
    if (mutation) {
      try {
        body = await request.json();
      } catch {
        throw new WorkError(400, "INVALID_INPUT", "Invalid JSON request body.");
      }
    }
    const result = await match.handler({
      db: prisma,
      actor: { userId: session.userId },
      params: match.params,
      query: new URL(request.url).searchParams,
      body,
      request,
    });
    if (mutation) await notifyCallInvalidation("work.changed");
    return result instanceof Response ? result : jsonNoStore(result ?? { ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
