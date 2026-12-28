import type { Prisma as RuntimePrisma } from "@/generated/prisma/client";
import {
  ALLOWED_ADMIN_IDENTITIES,
  INVITE_TOKEN_TTL_MS,
  PASSWORD_MAX_LENGTH,
  RECOVERY_TOKEN_TTL_MS,
  SESSION_TTL_MS,
  isValidEmail,
  normalizeEmail,
  type AdminIdentity,
} from "./constants";
import { DUMMY_PASSWORD_HASH, hashPassword, validatePassword, verifyPassword } from "./password";
import {
  ACTIVATE_IP_LIMIT,
  ACTIVATE_TOKEN_LIMIT,
  RECOVER_IP_LIMIT,
  RECOVER_TOKEN_LIMIT,
  RECOVERY_REQUEST_IP_LIMIT,
  RECOVERY_REQUEST_LIMIT,
  SIGN_IN_EMAIL_LIMIT,
  SIGN_IN_IP_LIMIT,
  consumeRateLimit,
} from "./rate-limit";
import {
  issueSession,
  revokeAllUserSessions,
  revokeSession,
  type AuthDb,
} from "./session";
import { generateOpaqueToken, hashAuthToken } from "./tokens";

export class AuthServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AuthServiceError";
    this.status = status;
  }
}

const GENERIC_INVALID_CREDENTIALS = "Invalid email or password.";
const GENERIC_INVALID_LINK = "This link is invalid or has expired.";
const GENERIC_TOO_MANY = "Too many attempts. Please try again later.";
const GENERIC_RECOVERY_REQUEST =
  "If that address belongs to an active account, contact your studio administrator directly to request an offline recovery link. No email is sent and requests are not followed up automatically.";

type AuditInput = {
  actorId?: string | null;
  entityType?: string;
  entityId: string;
  action: string;
  metadata?: RuntimePrisma.InputJsonValue;
};

async function writeAudit(db: AuthDb, input: AuditInput): Promise<void> {
  await db.activityLog.create({
    data: {
      actorId: input.actorId ?? null,
      entityType: input.entityType ?? "User",
      entityId: input.entityId,
      action: input.action,
      metadata: input.metadata,
    },
  });
}

function requireValidEmail(rawEmail: string): string {
  if (typeof rawEmail !== "string") throw new AuthServiceError(400, "A valid email is required.");
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new AuthServiceError(400, "A valid email is required.");
  return email;
}

function requireValidIdentity(identity: { name?: unknown; email?: unknown }): AdminIdentity {
  const email = requireValidEmail(typeof identity.email === "string" ? identity.email : "");
  const name = typeof identity.name === "string" ? identity.name.trim() : "";
  if (!name || name.length > 200) throw new AuthServiceError(400, "A valid name is required.");
  return { name, email };
}

export type SignInInput = {
  email: string;
  password: string;
  secret: string;
  salt: string;
  ip?: string;
  now?: Date;
  ttlMs?: number;
};

export async function signIn(
  db: AuthDb,
  input: SignInInput,
): Promise<{
  token: string;
  sessionId: string;
  expiresAt: Date;
  user: { id: string; email: string; name: string; role: "ADMIN"; mustChangePassword: boolean };
}> {
  const now = input.now ?? new Date();
  const email = typeof input.email === "string" ? normalizeEmail(input.email) : "";
  const ip = input.ip?.trim() || "unknown";

  const [emailLimit, ipLimit] = await Promise.all([
    consumeRateLimit(db, {
      scope: "sign-in-email",
      identifier: email || "empty",
      now,
      ...SIGN_IN_EMAIL_LIMIT,
    }),
    consumeRateLimit(db, {
      scope: "sign-in-ip",
      identifier: ip,
      now,
      ...SIGN_IN_IP_LIMIT,
    }),
  ]);
  if (!emailLimit.allowed || !ipLimit.allowed) {
    throw new AuthServiceError(429, GENERIC_TOO_MANY);
  }

  let user = null;
  if (isValidEmail(email)) {
    user = await db.user.findUnique({ where: { email } });
  }

  const password = typeof input.password === "string" ? input.password : "";
  let passwordOk = false;
  if (password.length <= PASSWORD_MAX_LENGTH) {
    if (user?.passwordHash) {
      passwordOk = await verifyPassword(password, user.passwordHash);
    } else {
      // Equalize timing for unknown/pending accounts without a stored hash.
      await verifyPassword(password, DUMMY_PASSWORD_HASH);
    }
  }

  if (!user || !passwordOk || user.state !== "ACTIVE" || user.role !== "ADMIN") {
    if (user) {
      await writeAudit(db, {
        actorId: user.id,
        entityId: user.id,
        action: "SIGN_IN_FAILED",
        metadata: { reason: "invalid_credentials" },
      });
    }
    throw new AuthServiceError(401, GENERIC_INVALID_CREDENTIALS);
  }

  // Re-check the account and credential version under a row lock inside the
  // transaction that creates the session and writes the audit entry, so a
  // concurrent recovery, reset or deactivation cannot leave a fresh session
  // for credentials/state that are no longer valid.
  const verifiedUserId = user.id;
  const verifiedVersion = user.version;
  const verifiedPasswordHash = user.passwordHash;
  return db.$transaction(async (tx: AuthDb) => {
    await tx.$queryRaw`
      SELECT \`id\` FROM \`User\` WHERE \`id\` = ${verifiedUserId} FOR UPDATE
    `;
    const current = await tx.user.findUnique({ where: { id: verifiedUserId } });
    if (
      !current ||
      current.state !== "ACTIVE" ||
      current.role !== "ADMIN" ||
      current.version !== verifiedVersion ||
      current.passwordHash !== verifiedPasswordHash
    ) {
      throw new AuthServiceError(401, GENERIC_INVALID_CREDENTIALS);
    }
    const session = await issueSession(tx, {
      userId: current.id,
      secret: input.secret,
      salt: input.salt,
      now,
      ttlMs: input.ttlMs ?? SESSION_TTL_MS,
    });
    await writeAudit(tx, {
      actorId: current.id,
      entityId: current.id,
      action: "SIGN_IN",
    });
    return {
      token: session.token,
      sessionId: session.sessionId,
      expiresAt: session.expiresAt,
      user: {
        id: current.id,
        email: current.email,
        name: current.name,
        role: "ADMIN" as const,
        mustChangePassword: current.mustChangePassword === true,
      },
    };
  });
}

/**
 * Change the signed-in member's own password. Requires the current password,
 * enforces the strong-password policy on the new one, clears the temporary-
 * password flag, and revokes every other session for the account.
 */
export async function changePassword(
  db: AuthDb,
  input: {
    userId: string;
    currentSessionId: string;
    currentPassword: string;
    newPassword: string;
    now?: Date;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  const policyError = validatePassword(input.newPassword);
  if (policyError) throw new AuthServiceError(400, policyError);
  if (typeof input.currentPassword !== "string" || !input.currentPassword) {
    throw new AuthServiceError(400, "Current password is required.");
  }
  const passwordHash = await hashPassword(input.newPassword);

  await db.$transaction(async (tx: AuthDb) => {
    await tx.$queryRaw`
      SELECT \`id\` FROM \`User\` WHERE \`id\` = ${input.userId} FOR UPDATE
    `;
    const current = await tx.user.findUnique({ where: { id: input.userId } });
    if (!current || current.state !== "ACTIVE" || current.role !== "ADMIN") {
      throw new AuthServiceError(401, "Authentication required.");
    }
    const currentOk = current.passwordHash
      ? await verifyPassword(input.currentPassword, current.passwordHash)
      : false;
    if (!currentOk) {
      throw new AuthServiceError(400, "Current password is incorrect.");
    }
    if (input.newPassword === input.currentPassword) {
      throw new AuthServiceError(400, "New password must be different from the current password.");
    }
    await tx.user.update({
      where: { id: current.id },
      data: { passwordHash, mustChangePassword: false, version: { increment: 1 } },
    });
    await tx.session.updateMany({
      where: {
        userId: current.id,
        revokedAt: null,
        id: { not: input.currentSessionId },
      },
      data: { revokedAt: now },
    });
    await writeAudit(tx, {
      actorId: current.id,
      entityId: current.id,
      action: "PASSWORD_CHANGED",
    });
  });
}

/**
 * Assign an administrator-issued temporary password and require a change at
 * next sign-in. The temporary credential is always stored as a salted PBKDF2
 * hash; it is deliberately exempt from the interactive password policy so
 * admins can hand out a short one-time value.
 */
export async function setTemporaryPassword(
  db: AuthDb,
  input: {
    email: string;
    temporaryPassword: string;
    actorId?: string | null;
    now?: Date;
  },
): Promise<{ userId: string; email: string }> {
  const now = input.now ?? new Date();
  const email = requireValidEmail(input.email);
  if (typeof input.temporaryPassword !== "string" || input.temporaryPassword.length < 8) {
    throw new AuthServiceError(400, "Temporary password must be at least 8 characters.");
  }
  if (input.temporaryPassword.length > PASSWORD_MAX_LENGTH) {
    throw new AuthServiceError(400, "Temporary password is too long.");
  }
  const passwordHash = await hashPassword(input.temporaryPassword);
  return db.$transaction(async (tx: AuthDb) => {
    const user = await tx.user.findUnique({ where: { email } });
    if (!user) throw new AuthServiceError(404, "Member not found.");
    await tx.$queryRaw`
      SELECT \`id\` FROM \`User\` WHERE \`id\` = ${user.id} FOR UPDATE
    `;
    const current = await tx.user.findUnique({ where: { id: user.id } });
    if (!current || current.role !== "ADMIN") {
      throw new AuthServiceError(404, "Member not found.");
    }
    await tx.user.update({
      where: { id: current.id },
      data: {
        passwordHash,
        mustChangePassword: true,
        state: "ACTIVE",
        activatedAt: current.activatedAt ?? now,
        version: { increment: 1 },
      },
    });
    await tx.session.updateMany({
      where: { userId: current.id, revokedAt: null },
      data: { revokedAt: now },
    });
    await writeAudit(tx, {
      actorId: input.actorId ?? null,
      entityId: current.id,
      action: "TEMP_PASSWORD_SET",
    });
    return { userId: current.id, email: current.email };
  });
}

export async function signOut(
  db: AuthDb,
  input: { sessionId: string; userId: string; now?: Date },
): Promise<void> {
  const now = input.now ?? new Date();
  await db.$transaction(async (tx: AuthDb) => {
    const revoked = await revokeSession(tx, input.sessionId, now);
    if (!revoked) {
      throw new AuthServiceError(500, "Unable to sign out right now. Please try again.");
    }
    await writeAudit(tx, {
      actorId: input.userId,
      entityId: input.userId,
      action: "SIGN_OUT",
    });
  });
}

async function createAuthToken(
  db: AuthDb,
  input: {
    email: string;
    purpose: "INVITE" | "RECOVERY";
    ttlMs: number;
    now: Date;
  },
): Promise<{ token: string; expiresAt: Date }> {
  // Any earlier unconsumed token of the same purpose for this address becomes
  // unusable when a new link is issued.
  await db.verificationToken.updateMany({
    where: { identifier: input.email, purpose: input.purpose, consumedAt: null },
    data: { consumedAt: input.now },
  });
  const token = generateOpaqueToken();
  const tokenHash = await hashAuthToken(token);
  const expiresAt = new Date(input.now.getTime() + input.ttlMs);
  await db.verificationToken.create({
    data: {
      identifier: input.email,
      purpose: input.purpose,
      tokenHash,
      expiresAt,
    },
  });
  return { token, expiresAt };
}

export async function issueInviteToken(
  db: AuthDb,
  input: { email: string; now?: Date; actorId?: string | null },
): Promise<{ token: string; expiresAt: Date; email: string }> {
  const now = input.now ?? new Date();
  const email = requireValidEmail(input.email);
  const user = await db.user.findUnique({ where: { email } });
  if (!user) throw new AuthServiceError(404, "Member not found.");
  return db.$transaction(async (tx: AuthDb) => {
    // Serialize issuance per account so concurrent requests cannot leave
    // multiple unconsumed links; each new link invalidates earlier ones.
    await tx.$queryRaw`
      SELECT \`id\` FROM \`User\` WHERE \`id\` = ${user.id} FOR UPDATE
    `;
    const current = await tx.user.findUnique({ where: { id: user.id } });
    if (!current) throw new AuthServiceError(404, "Member not found.");
    if (current.state !== "PENDING") {
      throw new AuthServiceError(409, "Only pending accounts can be invited.");
    }
    const issued = await createAuthToken(tx, {
      email,
      purpose: "INVITE",
      ttlMs: INVITE_TOKEN_TTL_MS,
      now,
    });
    await writeAudit(tx, {
      actorId: input.actorId ?? null,
      entityId: current.id,
      action: "INVITE_ISSUED",
      metadata: { purpose: "INVITE" },
    });
    return { ...issued, email };
  });
}

export async function issueRecoveryToken(
  db: AuthDb,
  input: { email: string; now?: Date; actorId?: string | null },
): Promise<{ token: string; expiresAt: Date; email: string }> {
  const now = input.now ?? new Date();
  const email = requireValidEmail(input.email);
  const user = await db.user.findUnique({ where: { email } });
  if (!user || user.state !== "ACTIVE") {
    throw new AuthServiceError(400, "Recovery is only available for active accounts.");
  }
  return db.$transaction(async (tx: AuthDb) => {
    // Serialize issuance per account so concurrent requests cannot leave
    // multiple unconsumed links; each new link invalidates earlier ones.
    await tx.$queryRaw`
      SELECT \`id\` FROM \`User\` WHERE \`id\` = ${user.id} FOR UPDATE
    `;
    const current = await tx.user.findUnique({ where: { id: user.id } });
    if (!current || current.state !== "ACTIVE") {
      throw new AuthServiceError(400, "Recovery is only available for active accounts.");
    }
    const issued = await createAuthToken(tx, {
      email,
      purpose: "RECOVERY",
      ttlMs: RECOVERY_TOKEN_TTL_MS,
      now,
    });
    await writeAudit(tx, {
      actorId: input.actorId ?? null,
      entityId: current.id,
      action: "RECOVERY_ISSUED",
      metadata: { purpose: "RECOVERY" },
    });
    return { ...issued, email };
  });
}

export async function activateWithInvite(
  db: AuthDb,
  input: { token: string; password: string; ip?: string; now?: Date },
): Promise<{ userId: string; email: string }> {
  const now = input.now ?? new Date();
  const passwordError = validatePassword(input.password);
  if (passwordError) throw new AuthServiceError(400, passwordError);
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token) throw new AuthServiceError(400, GENERIC_INVALID_LINK);
  const tokenHash = await hashAuthToken(token);
  const ip = input.ip?.trim() || "unknown";
  const [tokenLimit, ipLimit] = await Promise.all([
    consumeRateLimit(db, {
      scope: "activate-token",
      identifier: tokenHash,
      now,
      ...ACTIVATE_TOKEN_LIMIT,
    }),
    consumeRateLimit(db, {
      scope: "activate-ip",
      identifier: ip,
      now,
      ...ACTIVATE_IP_LIMIT,
    }),
  ]);
  if (!tokenLimit.allowed || !ipLimit.allowed) {
    throw new AuthServiceError(429, GENERIC_TOO_MANY);
  }
  const passwordHash = await hashPassword(input.password);

  return db.$transaction(async (tx: AuthDb) => {
    const record = await tx.verificationToken.findUnique({ where: { tokenHash } });
    if (
      !record ||
      record.purpose !== "INVITE" ||
      record.consumedAt ||
      record.expiresAt.getTime() <= now.getTime()
    ) {
      throw new AuthServiceError(400, GENERIC_INVALID_LINK);
    }
    const user = await tx.user.findUnique({ where: { email: record.identifier } });
    if (!user || user.state !== "PENDING" || user.role !== "ADMIN") {
      throw new AuthServiceError(400, GENERIC_INVALID_LINK);
    }
    const consumed = await tx.verificationToken.updateMany({
      where: { id: record.id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (consumed.count !== 1) throw new AuthServiceError(400, GENERIC_INVALID_LINK);
    const activated = await tx.user.updateMany({
      where: { id: user.id, state: "PENDING" },
      data: {
        passwordHash,
        state: "ACTIVE",
        activatedAt: now,
        version: { increment: 1 },
      },
    });
    if (activated.count !== 1) throw new AuthServiceError(400, GENERIC_INVALID_LINK);
    await writeAudit(tx, {
      actorId: user.id,
      entityId: user.id,
      action: "ACCOUNT_ACTIVATED",
    });
    return { userId: user.id, email: user.email };
  });
}

export async function recoverWithToken(
  db: AuthDb,
  input: { token: string; password: string; ip?: string; now?: Date },
): Promise<{ userId: string; email: string }> {
  const now = input.now ?? new Date();
  const passwordError = validatePassword(input.password);
  if (passwordError) throw new AuthServiceError(400, passwordError);
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token) throw new AuthServiceError(400, GENERIC_INVALID_LINK);
  const tokenHash = await hashAuthToken(token);
  const ip = input.ip?.trim() || "unknown";
  const [tokenLimit, ipLimit] = await Promise.all([
    consumeRateLimit(db, {
      scope: "recover-token",
      identifier: tokenHash,
      now,
      ...RECOVER_TOKEN_LIMIT,
    }),
    consumeRateLimit(db, {
      scope: "recover-ip",
      identifier: ip,
      now,
      ...RECOVER_IP_LIMIT,
    }),
  ]);
  if (!tokenLimit.allowed || !ipLimit.allowed) {
    throw new AuthServiceError(429, GENERIC_TOO_MANY);
  }
  const passwordHash = await hashPassword(input.password);

  return db.$transaction(async (tx: AuthDb) => {
    const record = await tx.verificationToken.findUnique({ where: { tokenHash } });
    if (
      !record ||
      record.purpose !== "RECOVERY" ||
      record.consumedAt ||
      record.expiresAt.getTime() <= now.getTime()
    ) {
      throw new AuthServiceError(400, GENERIC_INVALID_LINK);
    }
    const user = await tx.user.findUnique({ where: { email: record.identifier } });
    if (!user || user.state !== "ACTIVE" || user.role !== "ADMIN") {
      throw new AuthServiceError(400, GENERIC_INVALID_LINK);
    }
    const consumed = await tx.verificationToken.updateMany({
      where: { id: record.id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (consumed.count !== 1) throw new AuthServiceError(400, GENERIC_INVALID_LINK);
    const updated = await tx.user.updateMany({
      where: { id: user.id, state: "ACTIVE" },
      data: { passwordHash, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new AuthServiceError(400, GENERIC_INVALID_LINK);
    await tx.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now },
    });
    await writeAudit(tx, {
      actorId: user.id,
      entityId: user.id,
      action: "PASSWORD_RECOVERED",
    });
    return { userId: user.id, email: user.email };
  });
}

/**
 * Unauthenticated recovery requests are rate-limited and always answered
 * generically. No token is ever minted, no email is sent, and no response
 * varies for known/unknown accounts. Offline administrator-issued links are
 * created through the controlled admin command only.
 */
export async function requestRecovery(
  db: AuthDb,
  input: { email: string; ip?: string; now?: Date },
): Promise<{ ok: true; message: string }> {
  const now = input.now ?? new Date();
  const email = typeof input.email === "string" ? normalizeEmail(input.email) : "";
  const ip = input.ip?.trim() || "unknown";
  const [emailLimit, ipLimit] = await Promise.all([
    consumeRateLimit(db, {
      scope: "recovery-email",
      identifier: email || "empty",
      now,
      ...RECOVERY_REQUEST_LIMIT,
    }),
    consumeRateLimit(db, {
      scope: "recovery-ip",
      identifier: ip,
      now,
      ...RECOVERY_REQUEST_IP_LIMIT,
    }),
  ]);
  if (!emailLimit.allowed || !ipLimit.allowed) {
    throw new AuthServiceError(429, GENERIC_TOO_MANY);
  }
  return { ok: true, message: GENERIC_RECOVERY_REQUEST };
}

export async function bootstrapAdmins(
  db: AuthDb,
  identities: ReadonlyArray<{ name: string; email: string }> = ALLOWED_ADMIN_IDENTITIES,
  now: Date = new Date(),
): Promise<{ created: number; existing: number; emails: string[] }> {
  if (!identities.length) throw new AuthServiceError(400, "At least one identity is required.");
  const normalized = identities.map(requireValidIdentity);
  const seen = new Set<string>();
  for (const identity of normalized) {
    if (seen.has(identity.email)) {
      throw new AuthServiceError(400, "Duplicate email in bootstrap identities.");
    }
    seen.add(identity.email);
  }

  return db.$transaction(async (tx: AuthDb) => {
    let created = 0;
    let existing = 0;
    for (const identity of normalized) {
      const current = await tx.user.findUnique({ where: { email: identity.email } });
      if (current) {
        existing += 1;
        continue;
      }
      const user = await tx.user.create({
        data: {
          email: identity.email,
          name: identity.name,
          role: "ADMIN",
          state: "PENDING",
        },
      });
      created += 1;
      await writeAudit(tx, {
        entityType: "Bootstrap",
        entityId: user.id,
        action: "ADMIN_PROVISIONED",
        metadata: { createdAt: now.toISOString() },
      });
    }
    return { created, existing, emails: normalized.map((i) => i.email) };
  });
}

export async function addMember(
  db: AuthDb,
  input: { name: string; email: string; actorId?: string | null },
) {
  const identity = requireValidIdentity(input);
  return db.$transaction(async (tx: AuthDb) => {
    const existing = await tx.user.findUnique({ where: { email: identity.email } });
    if (existing) throw new AuthServiceError(409, "A member with this email already exists.");
    const user = await tx.user.create({
      data: { email: identity.email, name: identity.name, role: "ADMIN", state: "PENDING" },
    });
    await writeAudit(tx, {
      actorId: input.actorId ?? null,
      entityId: user.id,
      action: "MEMBER_ADDED",
    });
    return user;
  });
}

export async function revokeSessionsForUser(
  db: AuthDb,
  input: { userId: string; actorId?: string | null; now?: Date },
): Promise<number> {
  const now = input.now ?? new Date();
  const count = await revokeAllUserSessions(db, input.userId, now);
  await writeAudit(db, {
    actorId: input.actorId ?? null,
    entityId: input.userId,
    action: "SESSIONS_REVOKED",
    metadata: { count },
  });
  return count;
}

export async function resetUserAccess(
  db: AuthDb,
  input: { email: string; actorId?: string | null; now?: Date },
): Promise<{ token: string; expiresAt: Date; email: string }> {
  const now = input.now ?? new Date();
  const email = requireValidEmail(input.email);
  return db.$transaction(async (tx: AuthDb) => {
    const user = await tx.user.findUnique({ where: { email } });
    if (!user) throw new AuthServiceError(404, "Member not found.");
    await tx.$queryRaw`
      SELECT \`id\` FROM \`User\` WHERE \`id\` = ${user.id} FOR UPDATE
    `;
    const current = await tx.user.findUnique({ where: { id: user.id } });
    if (!current) throw new AuthServiceError(404, "Member not found.");
    if (current.state !== "ACTIVE") {
      throw new AuthServiceError(409, "Only active accounts can be reset.");
    }
    const revoked = await tx.session.updateMany({
      where: { userId: current.id, revokedAt: null },
      data: { revokedAt: now },
    });
    // Clear the stored credential so the old password cannot sign in while a
    // recovery is pending. The account stays ACTIVE so the recovery link works.
    await tx.user.update({
      where: { id: current.id },
      data: { passwordHash: null, version: { increment: 1 } },
    });
    const issued = await createAuthToken(tx, {
      email,
      purpose: "RECOVERY",
      ttlMs: RECOVERY_TOKEN_TTL_MS,
      now,
    });
    await writeAudit(tx, {
      actorId: input.actorId ?? null,
      entityId: current.id,
      action: "ACCOUNT_RESET",
      metadata: { sessionsRevoked: revoked.count },
    });
    return { ...issued, email };
  });
}

/**
 * Deactivate an account and revoke all its sessions. The transaction locks
 * active ADMIN rows so two concurrent deactivations cannot remove the last
 * active administrator. Deactivating an already inactive account is
 * idempotent.
 */
export async function deactivateUser(
  db: AuthDb,
  input: { userId: string; actorId?: string | null; now?: Date },
) {
  const now = input.now ?? new Date();
  return db.$transaction(async (tx: AuthDb) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT \`id\` FROM \`User\`
      WHERE \`role\` = 'ADMIN' AND \`state\` = 'ACTIVE'
      FOR UPDATE
    `;
    const target = await tx.user.findUnique({ where: { id: input.userId } });
    if (!target) throw new AuthServiceError(404, "Member not found.");
    if (target.state === "INACTIVE") return target;
    if (target.role === "ADMIN" && target.state === "ACTIVE" && locked.length <= 1) {
      throw new AuthServiceError(409, "Cannot deactivate the last active administrator.");
    }
    const updated = await tx.user.update({
      where: { id: target.id },
      data: { state: "INACTIVE", version: { increment: 1 } },
    });
    await tx.session.updateMany({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: now },
    });
    await writeAudit(tx, {
      actorId: input.actorId ?? null,
      entityId: target.id,
      action: "MEMBER_DEACTIVATED",
    });
    return updated;
  });
}
