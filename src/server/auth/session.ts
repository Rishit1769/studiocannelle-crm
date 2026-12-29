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
  /** True while the account still uses an administrator-issued temporary password. */
  mustChangePassword?: boolean;
};

type JwtClaims = {
  userId: string;
  sessionId: string;
  sessionToken: string;
  expiresAt: Date;
};

/**
 * Minimized credential safe to persist in a Durable Object socket attachment:
 * validated non-bearer session/user ids, the effective expiry bounded by both
 * the original JWT `exp` and the stored MySQL session expiry, and a SHA-256
 * hash of the opaque session token used only for equality checks. Raw JWTs and
 * raw session tokens must never be stored or forwarded to the DO.
 */
export type RealtimeSessionCredential = {
  sessionId: string;
  userId: string;
  expiresAt: number;
  tokenHash: string;
};

function isValidRealtimeCredential(value: unknown): value is RealtimeSessionCredential {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.sessionId !== "string" || !record.sessionId || record.sessionId.length > 191) {
    return false;
  }
  if (typeof record.userId !== "string" || !record.userId || record.userId.length > 191) {
    return false;
  }
  if (
    typeof record.expiresAt !== "number" ||
    !Number.isFinite(record.expiresAt) ||
    !Number.isInteger(record.expiresAt) ||
    record.expiresAt <= 0
  ) {
    return false;
  }
  if (typeof record.tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(record.tokenHash)) {
    return false;
  }
  return true;
}

export function parseRealtimeSessionCredential(
  value: unknown,
): RealtimeSessionCredential | null {
  if (!isValidRealtimeCredential(value)) return null;
  return {
    sessionId: value.sessionId,
    userId: value.userId,
    expiresAt: value.expiresAt,
    tokenHash: value.tokenHash,
  };
}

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
    return {
      userId: sub,
      sessionId: sid,
      sessionToken: st,
      expiresAt: new Date(exp * 1000),
    };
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

type VerifiedSessionRow = {
  id: string;
  userId: string;
  tokenHash: string;
  revokedAt: Date | null;
  expiresAt: Date;
  user: {
    id: string;
    email: string;
    name: string;
    state: string;
    role: string;
    mustChangePassword: boolean;
  };
};

async function loadVerifiedSession(
  db: AuthDb,
  input: { token: string; secret: string; salt: string; now?: Date; allowPasswordChange?: boolean },
): Promise<{ session: VerifiedSessionRow; claims: JwtClaims; tokenHash: string } | null> {
  const now = input.now ?? new Date();
  const claims = await verifySessionJwt({ ...input, now });
  if (!claims) return null;
  const tokenHash = await hashAuthToken(claims.sessionToken);
  const session = (await db.session.findUnique({
    where: { tokenHash },
    include: { user: true },
  })) as VerifiedSessionRow | null;
  if (!session) return null;
  if (session.id !== claims.sessionId || session.userId !== claims.userId) return null;
  if (session.revokedAt) return null;
  if (session.expiresAt.getTime() <= now.getTime()) return null;
  if (session.user.state !== "ACTIVE") return null;
  if (session.user.role !== "ADMIN") return null;
  if (session.user.mustChangePassword && !input.allowPasswordChange) return null;
  return { session, claims, tokenHash };
}

/**
 * Verify a session JWT and the matching hashed session row. Every protected
 * operation must call this (or a wrapper) so revocation, expiry and active
 * ADMIN membership are re-checked against MySQL each time.
 *
 * Accounts still on the default password are rejected. Only the password
 * change and sign-out flows may pass `allowPasswordChange`.
 */
export async function verifySession(
  db: AuthDb,
  input: { token: string; secret: string; salt: string; now?: Date; allowPasswordChange?: boolean },
): Promise<AuthSession | null> {
  const verified = await loadVerifiedSession(db, input);
  if (!verified) return null;
  const { session } = verified;
  return {
    sessionId: session.id,
    userId: session.user.id,
    email: session.user.email,
    name: session.user.name,
    role: "ADMIN",
    expiresAt: session.expiresAt,
    mustChangePassword: session.user.mustChangePassword === true,
  };
}

/**
 * Initial realtime authorization: verify the JWT (including its `exp`) and the
 * matching MySQL session row once, then return only the minimized durable
 * credential. The effective expiry is the earlier of the original JWT expiry
 * and the stored session expiry, so later checks cannot outlive the JWT.
 */
export async function verifyRealtimeCredential(
  db: AuthDb,
  input: { token: string; secret: string; salt: string; now?: Date },
): Promise<RealtimeSessionCredential | null> {
  const verified = await loadVerifiedSession(db, input);
  if (!verified) return null;
  const { session, claims, tokenHash } = verified;
  const dbExpiry = session.expiresAt.getTime();
  const jwtExpiry = claims.expiresAt.getTime();
  return {
    sessionId: session.id,
    userId: session.userId,
    expiresAt: Math.min(dbExpiry, jwtExpiry),
    tokenHash,
  };
}

/**
 * Re-check a previously minimized realtime credential against MySQL by session
 * id on every broadcast. Enforces user identity, hashed-token equality,
 * revocation, stored session expiry, the original JWT expiry bound captured at
 * connect time, and active ADMIN membership. Fails closed on any error.
 */
export async function verifyRealtimeSessionBinding(
  db: AuthDb,
  input: unknown,
  options: { now?: Date } = {},
): Promise<boolean> {
  const credential = parseRealtimeSessionCredential(input);
  if (!credential) return false;
  const now = options.now ?? new Date();
  if (credential.expiresAt <= now.getTime()) return false;
  try {
    const session = await db.session.findUnique({
      where: { id: credential.sessionId },
      include: { user: true },
    });
    if (!session) return false;
    if (session.userId !== credential.userId) return false;
    if (session.tokenHash !== credential.tokenHash) return false;
    if (session.revokedAt) return false;
    if (session.expiresAt.getTime() <= now.getTime()) return false;
    if (session.user.state !== "ACTIVE") return false;
    if (session.user.role !== "ADMIN") return false;
    if (session.user.mustChangePassword) return false;
    return true;
  } catch {
    return false;
  }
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
