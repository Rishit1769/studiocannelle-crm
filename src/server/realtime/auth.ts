import {
  verifyRealtimeCredential as verifySessionRealtimeCredential,
  verifyRealtimeSessionBinding,
  type AuthDb,
  type RealtimeSessionCredential,
} from "../auth/session";
import { createPrismaClient } from "../db/client";
import type { RealtimeEnv } from "./types";

export type { RealtimeSessionCredential };

export async function verifyRealtimeCredential(
  db: AuthDb,
  env: RealtimeEnv,
  token: string,
  salt: string,
  now?: Date,
): Promise<RealtimeSessionCredential | null> {
  if (!env.AUTH_SECRET) return null;
  try {
    return await verifySessionRealtimeCredential(db, {
      token,
      secret: env.AUTH_SECRET,
      salt,
      now,
    });
  } catch {
    return null;
  }
}

export async function verifyRealtimeBinding(
  db: AuthDb,
  env: RealtimeEnv,
  credential: unknown,
  now?: Date,
): Promise<boolean> {
  if (!env.AUTH_SECRET) return false;
  return verifyRealtimeSessionBinding(db, credential, { now });
}

/**
 * Creates a short-lived Prisma client for realtime authorization checks.
 * Hyperdrive remains the Worker runtime connection; DATABASE_URL is only a
 * fallback when no binding is present. Returns null if neither is configured.
 */
export function createRealtimePrisma(env: RealtimeEnv): AuthDb | null {
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) return null;
  try {
    return createPrismaClient(url);
  } catch {
    return null;
  }
}
