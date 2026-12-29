import type { PrismaClient } from "@/generated/prisma/client";
import type { AuthSession } from "@/server/auth/session";
import { getSessionFromRequest } from "@/server/auth/http";

export class PermissionError extends Error {
  readonly status: number;
  constructor(message = "Authentication required.", status = 401) {
    super(message);
    this.name = "PermissionError";
    this.status = status;
  }
}

/**
 * Standardized role guard for services and route handlers. `AuthSession` is
 * produced by a fresh database-backed verification, so callers must always
 * obtain/verify the session per request before granting access.
 */
export const PASSWORD_CHANGE_REQUIRED_MESSAGE = "You must set a new password before continuing.";

export function requireActiveAdmin(session: AuthSession | null | undefined): AuthSession {
  if (!session) throw new PermissionError("Authentication required.", 401);
  if (session.role !== "ADMIN") throw new PermissionError("Access denied.", 403);
  if (session.mustChangePassword) {
    throw new PermissionError(PASSWORD_CHANGE_REQUIRED_MESSAGE, 403);
  }
  return session;
}

export async function requireRequestAdmin(
  request: Request,
): Promise<{ session: AuthSession; prisma: PrismaClient }> {
  const { getPrismaClient } = await import("@/server/db");
  const prisma = await getPrismaClient();
  const session = await getSessionFromRequest(request, prisma);
  requireActiveAdmin(session);
  return { session: session as AuthSession, prisma };
}
