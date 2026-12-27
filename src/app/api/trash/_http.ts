import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { jsonNoStore } from "@/server/auth/http";
import { PermissionError } from "@/server/permissions";
import { TrashServiceError } from "@/server/services/trash";
import { StorageUnavailableError } from "@/server/storage/r2";

export function handleTrashError(error: unknown): NextResponse {
  if (error instanceof PermissionError) {
    return jsonNoStore(
      {
        error: error.message,
        code: error.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
      },
      { status: error.status },
    );
  }
  if (error instanceof TrashServiceError) {
    return jsonNoStore(
      {
        error: error.message,
        code: error.code,
        ...(error.details ?? {}),
      },
      { status: error.status },
    );
  }
  if (error instanceof StorageUnavailableError) {
    return jsonNoStore(
      { error: "Private attachment storage is not available.", code: "STORAGE_UNAVAILABLE" },
      { status: 503 },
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
    throw new TrashServiceError(400, "INVALID_INPUT", "Invalid JSON request body.");
  }
}
