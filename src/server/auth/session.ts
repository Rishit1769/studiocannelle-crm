import { decode, encode } from "next-auth/jwt";
import { SESSION_TTL_MS } from "./constants";
import { generateOpaqueToken, hashAuthToken } from "./tokens";

// Runtime (Cloudflare generator) and Node runner (nodejs generator) Prisma
// clients share the same schema but have nominally incompatible generated
// types. Services are exercised by both, so the shared structural parameter
// is intentionally loose at this boundary.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AuthDb = any;

export type AuthSession = {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  role: "ADMIN";
  expiresAt: Date;
};

type JwtClaims = { userId: string; sessionId: string; sessionToken: string };

export async function issueSessionJwt(input: {
  userId: string;
  sessionId: string;
  sessionToken: string;
  secret: string;
  salt: string;
  ttlMs?: number;
}): Promise<string> {
  const maxAge = Math.max(1, Math.floor((input.ttlMs ?? SESSION_TTL_MS) / 1000));
  return encode({
    token: { sub: input.userId, sid: input.sessionId, st: input.sessionToken },
    secret: input.secret,
    salt: input.salt,
    maxAge,
  });
}

/**
 * Decode an Auth.js JWT and explicitly enforce its `exp` claim. Auth.js
 * `decode()` alone does not reject expired tokens, so expiry is checked here
 * before any database lookup.
 */
export async function verifySessionJwt(input: {
  token: string;
  secret: string;
  salt: string;
  now?: Date;
}): Promise<JwtClaims | null> {
  const now = input.now ?? new Date();
  try {
    const decoded = await decode({ token: input.token, secret: input.secret, salt: input.salt });
    if (!decoded) return null;
    const exp = (decoded as { exp?: unknown }).exp;
    if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
    if (exp * 1000 <= now.getTime()) return null;
    const sub = (decoded as { sub?: unknown }).sub;
    const sid = (decoded as { sid?: unknown }).sid;
    const st = (decoded as { st?: unknown }).st;
    if (typeof sub !== "string" || !sub) return null;
    if (typeof sid !== "string" || !sid) return null;
    if (typeof st !== "string" || st.length < 32) return null;
    return { userId: sub, sessionId: sid, sessionToken: st };
  } catch {
    return null;
  }
}

export async function issueSession(
  db: AuthDb,
  input: {
    userId: string;
    secret: string;
    salt: string;
    now?: Date;
    ttlMs?: number;
  },
): Promise<{ sessionId: string; token: string; expiresAt: Date }> {
  const now = input.now ?? new Date();
  const ttlMs = input.ttlMs ?? SESSION_TTL_MS;
  const sessionToken = generateOpaqueToken();
  const tokenHash = await hashAuthToken(sessionToken);
  const expiresAt = new Date(now.getTime() + ttlMs);
  const session = await db.session.create({
    data: { userId: input.userId, tokenHash, expiresAt },
  });
  const token = await issueSessionJwt({
    userId: input.userId,
    sessionId: session.id,
    sessionToken,
    secret: input.secret,
    salt: input.salt,
    ttlMs,
  });
  return { sessionId: session.id, token, expiresAt };
}

/**
 * Verify a session JWT and the matching hashed session row. Every protected
 * operation must call this (or a wrapper) so revocation, expiry and active
 * ADMIN membership are re-checked against MySQL each time.
 */
export async function verifySession(
  db: AuthDb,
  input: { token: string; secret: string; salt: string; now?: Date },
): Promise<AuthSession | null> {
  const now = input.now ?? new Date();
  const claims = await verifySessionJwt({ ...input, now });
  if (!claims) return null;
  const tokenHash = await hashAuthToken(claims.sessionToken);
  const session = await db.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  });
  if (!session) return null;
  if (session.id !== claims.sessionId || session.userId !== claims.userId) return null;
  if (session.revokedAt) return null;
  if (session.expiresAt.getTime() <= now.getTime()) return null;
  if (session.user.state !== "ACTIVE") return null;
  if (session.user.role !== "ADMIN") return null;
  return {
    sessionId: session.id,
    userId: session.user.id,
    email: session.user.email,
    name: session.user.name,
    role: "ADMIN",
    expiresAt: session.expiresAt,
  };
}

/**
 * Revoke a single session. Returns true only when an unrevoked session row
 * was actually transitioned to revoked, so callers cannot falsely report a
 * successful sign-out.
 */
export async function revokeSession(
  db: AuthDb,
  sessionId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const result = await db.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: now },
  });
  return result.count === 1;
}

export async function revokeAllUserSessions(
  db: AuthDb,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const result = await db.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now },
  });
  return result.count;
}
