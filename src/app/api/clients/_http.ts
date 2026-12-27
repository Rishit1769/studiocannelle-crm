import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { jsonNoStore } from "@/server/auth/http";
import { PermissionError } from "@/server/permissions";
import { ClientServiceError } from "@/server/services/clients";

export function handleClientsError(error: unknown): NextResponse {
  if (error instanceof PermissionError) {
    return jsonNoStore(
      {
        error: error.message,
        code: error.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
      },
      { status: error.status },
    );
  }
  if (error instanceof ClientServiceError) {
    return jsonNoStore(
      {
        error: error.message,
        code: error.code,
        ...(error.details ?? {}),
      },
      { status: error.status },
    );
  }
  if (error instanceof ZodError) {
    return jsonNoStore(
      {
        error: "Validation failed.",
        code: "INVALID_INPUT",
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }
  return jsonNoStore(
    { error: "Unable to complete the request.", code: "INTERNAL_ERROR" },
    { status: 500 },
  );
}

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ClientServiceError(400, "INVALID_INPUT", "Invalid JSON request body.");
  }
}

export function parseRouteId(raw: string): string {
  const value = raw.trim();
  if (!value || value.length > 191) {
    throw new ClientServiceError(400, "INVALID_INPUT", "Invalid identifier.");
  }
  return value;
}
