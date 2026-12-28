import type { AuthDb } from "@/server/auth/session";
import { resolveTimeZone } from "@/lib/validation/clients";

export type WorkDb = AuthDb;
export type Actor = { userId: string };

export class WorkError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WorkError";
  }
}

export const notFound = (what = "Record") => new WorkError(404, "NOT_FOUND", `${what} not found.`);
export const stale = () =>
  new WorkError(409, "STALE_VERSION", "This record was changed by someone else. Reload and try again.");

/** Relation filter that hides records belonging to a soft-deleted client. */
export const visibleClient = { OR: [{ clientId: null }, { client: { deletedAt: null } }] };

export async function audit(
  db: WorkDb,
  actorId: string | null,
  entityType: string,
  entityId: string,
  action: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await db.activityLog.create({ data: { actorId, entityType, entityId, action, metadata } });
}

export async function assertActiveMembers(db: WorkDb, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const unique = [...new Set(ids)];
  const count = await db.user.count({ where: { id: { in: unique }, state: "ACTIVE" } });
  if (count !== unique.length) {
    throw new WorkError(400, "INVALID_MEMBER", "Choose active workspace members.");
  }
}

export async function assertVisibleClient(db: WorkDb, clientId: string | null | undefined) {
  if (!clientId) return null;
  const client = await db.client.findFirst({ where: { id: clientId, deletedAt: null } });
  if (!client) throw notFound("Client");
  return client;
}

export async function actorTimeZone(db: WorkDb, userId: string): Promise<string> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  return resolveTimeZone(user?.timezone);
}

export const iso = (value: Date | null | undefined): string | null =>
  value ? value.toISOString() : null;
