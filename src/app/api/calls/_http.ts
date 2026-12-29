import type { NextResponse } from "next/server";
import { ZodError } from "zod";
import { jsonNoStore } from "@/server/auth/http";
import { PermissionError } from "@/server/permissions";
import { CallServiceError } from "@/server/services/calls";
import { CallAudioError } from "@/server/services/call-audio";

export function handleCallsError(error: unknown): NextResponse {
  if (error instanceof PermissionError) {
    return jsonNoStore(
      {
        error: error.message,
        code: error.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
      },
      { status: error.status },
    );
  }
  if (error instanceof CallServiceError || error instanceof CallAudioError) {
    return jsonNoStore(
      {
        error: error.message,
        code: error.code,
        ...((error instanceof CallServiceError ? error.details : undefined) ?? {}),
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
    throw new CallServiceError(400, "INVALID_INPUT", "Invalid JSON request body.");
  }
}

export function parseRouteId(raw: string): string {
  const value = raw.trim();
  if (!value || value.length > 191) {
    throw new CallServiceError(400, "INVALID_INPUT", "Invalid identifier.");
  }
  return value;
}

export function queryParamsToObject(url: URL): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) {
    params[key] = value;
  }
  return params;
}
