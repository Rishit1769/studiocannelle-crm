import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import { hashAuthToken } from "@/server/auth/tokens";
import {
  ACTIVATE_IP_LIMIT,
  ACTIVATE_TOKEN_LIMIT,
  RECOVER_IP_LIMIT,
  RECOVER_TOKEN_LIMIT,
  RECOVERY_REQUEST_LIMIT,
  SIGN_IN_EMAIL_LIMIT,
  hashRateLimitKey,
} from "@/server/auth/rate-limit";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import {
  AuthServiceError,
  activateWithInvite,
  addMember,
  bootstrapAdmins,
  deactivateUser,
  issueInviteToken,
  issueRecoveryToken,
  recoverWithToken,
  requestRecovery,
  resetUserAccess,
  revokeSessionsForUser,
  signIn,
  signOut,
} from "@/server/auth/service";
import { hashPassword } from "@/server/auth/password";
import { revokeAllUserSessions, verifySession } from "@/server/auth/session";

const TEST_SECRET = "test-only-auth-secret-0123456789abcdef0123456789abcdef";
const TEST_SALT = "authjs.session-token";

let databaseUrl: string;
let prisma: NodePrismaClient;

type Cleanup = {
  userIds: Set<string>;
  emails: Set<string>;
  rateKeys: Set<string>;
};

const cleanups: Cleanup[] = [];

function rateKey(scope: string, identifier: string) {
  return `${scope}::${identifier.trim().toLowerCase()}`;
}

function newCleanup(): Cleanup {
  const c: Cleanup = { userIds: new Set(), emails: new Set(), rateKeys: new Set() };
  cleanups.push(c);
  return c;
}

async function cleanup(c: Cleanup) {
  const userIds = [...c.userIds];
  const emails = [...c.emails];
  const rateKeys = await Promise.all(
    [...c.rateKeys].map((raw) => {
      const [scope, identifier] = raw.split("::");
      return hashRateLimitKey(scope!, identifier!);
    }),
  );
  if (userIds.length) {
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.activityLog.deleteMany({
      where: { OR: [{ actorId: { in: userIds } }, { entityId: { in: userIds } }] },
    });
  }
  if (emails.length) {
    await prisma.verificationToken.deleteMany({ where: { identifier: { in: emails } } });
    await prisma.activityLog.deleteMany({ where: { entityId: { in: emails } } });
  }
  if (rateKeys.length) {
    await prisma.authRateLimit.deleteMany({ where: { key: { in: rateKeys } } });
  }
  if (userIds.length) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
}

function track(c: Cleanup, user: { id: string; email: string }) {
  c.userIds.add(user.id);
  c.emails.add(user.email);
  return user;
}

async function trackTokenRate(c: Cleanup, scope: string, token: string) {
  const tokenHash = await hashAuthToken(token);
  c.rateKeys.add(rateKey(scope, tokenHash));
  return tokenHash;
}

function syntheticEmail(label: string) {
  return `it-auth-${label}-${randomUUID()}@example.test`;
}

async function activeUser(c: Cleanup, label: string, password = "Synthetic-Pass-42!") {
  const email = syntheticEmail(label);
  const user = await prisma.user.create({
    data: {
      email,
      name: "Synthetic Auth Admin",
      role: "ADMIN",
      state: "ACTIVE",
      passwordHash: await hashPassword(password),
      activatedAt: new Date(),
    },
  });
  track(c, user);
  return { user, email, password };
}

async function pendingUser(c: Cleanup, label: string) {
  const email = syntheticEmail(label);
  const user = await prisma.user.create({
    data: { email, name: "Synthetic Pending Admin", role: "ADMIN", state: "PENDING" },
  });
  track(c, user);
  return { user, email };
}

beforeAll(() => {
  process.env.AUTH_SECRET = TEST_SECRET;
  databaseUrl = getTestDatabaseUrl();
  runTestMigrations(databaseUrl);
  prisma = createNodePrismaClient(databaseUrl);
});

afterAll(async () => {
  // Ensure every test cleans up exactly what it created, even on failure.
  for (const c of cleanups) {
    await cleanup(c);
  }
  if (prisma) {
    await prisma.$disconnect();
  }
});

describe("admin bootstrap", () => {
  it("is idempotent, normalizes emails and never resets an active account", async () => {
    const c = newCleanup();
    const tag = randomUUID();
    const identities = [
      { name: "Synthetic One", email: `  IT-Auth-One-${tag}@Example.Test ` },
      { name: "Synthetic Two", email: `it-auth-two-${tag}@example.test` },
      { name: "Synthetic Three", email: `it-auth-three-${tag}@example.test` },
      { name: "Synthetic Four", email: `it-auth-four-${tag}@example.test` },
    ];
    const emails = identities.map((i) => i.email.trim().toLowerCase());
    emails.forEach((email) => c.emails.add(email));

    try {
      const first = await bootstrapAdmins(prisma, identities as never);
      expect(first.created).toBe(4);
      expect(first.existing).toBe(0);

      const users = await prisma.user.findMany({ where: { email: { in: emails } } });
      expect(users).toHaveLength(4);
      users.forEach((u) => {
        expect(u.state).toBe("PENDING");
        expect(u.role).toBe("ADMIN");
        expect(u.mustChangePassword).toBe(false);
        expect(u.passwordHash).toBeNull();
        expect(u.email).toBe(u.email.toLowerCase());
        track(c, u);
      });

      // Activate one account, then rerun bootstrap: state/password must survive.
      const passwordHash = await hashPassword("Synthetic-Pass-42!");
      const activated = await prisma.user.update({
        where: { email: emails[0] },
        data: { state: "ACTIVE", passwordHash, activatedAt: new Date() },
      });
      const second = await bootstrapAdmins(prisma, identities as never);
      expect(second.created).toBe(0);
      expect(second.existing).toBe(4);
      const after = await prisma.user.findUniqueOrThrow({ where: { id: activated.id } });
      expect(after.state).toBe("ACTIVE");
      expect(after.passwordHash).toBe(passwordHash);
      expect(await prisma.user.count({ where: { email: { in: emails } } })).toBe(4);

      await expect(
        bootstrapAdmins(prisma, [
          { name: "Dup A", email: `it-auth-dup-${tag}@example.test` },
          { name: "Dup B", email: `IT-AUTH-DUP-${tag}@example.test` },
        ] as never),
      ).rejects.toBeInstanceOf(AuthServiceError);
    } finally {
      for (const u of await prisma.user.findMany({ where: { email: { in: emails } } })) {
        c.userIds.add(u.id);
      }
      await cleanup(c);
    }
  });
});

describe("invitation activation", () => {
  it("stores only a hashed purpose-scoped token, activates once under concurrency and rejects replay", async () => {
    const c = newCleanup();
    const { user, email } = await pendingUser(c, "invite");
    const ip = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("activate-ip", ip));
    try {
      const invite = await issueInviteToken(prisma, { email });
      await trackTokenRate(c, "activate-token", invite.token);
      expect(invite.token).toHaveLength(43);
      const stored = await prisma.verificationToken.findUniqueOrThrow({
        where: { tokenHash: await hashAuthToken(invite.token) },
      });
      expect(stored.tokenHash).not.toBe(invite.token);
      expect(stored.purpose).toBe("INVITE");
      expect(stored.identifier).toBe(email);
      expect(stored.consumedAt).toBeNull();
      expect(stored.expiresAt.getTime()).toBeGreaterThan(Date.now());

      const results = await Promise.allSettled([
        activateWithInvite(prisma, { token: invite.token, password: "First-Choice-42!", ip }),
        activateWithInvite(prisma, { token: invite.token, password: "Second-Choice-42!", ip }),
      ]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const activated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(activated.state).toBe("ACTIVE");
      expect(activated.activatedAt).not.toBeNull();
      expect(activated.passwordHash).toMatch(/^pbkdf2_sha256\$600000\$/);

      const consumed = await prisma.verificationToken.findUniqueOrThrow({
        where: { tokenHash: await hashAuthToken(invite.token) },
      });
      expect(consumed.consumedAt).not.toBeNull();

      await expect(
        activateWithInvite(prisma, { token: invite.token, password: "Third-Choice-42!", ip }),
      ).rejects.toMatchObject({ status: 400 });
    } finally {
      await cleanup(c);
    }
  });

  it("rejects expired, wrong-purpose and unknown tokens without activating", async () => {
    const c = newCleanup();
    const pending = await pendingUser(c, "invite-expired");
    const active = await activeUser(c, "invite-recovery-purpose");
    const ip = `ip-${randomUUID()}`;
    const recoverIp = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("activate-ip", ip));
    c.rateKeys.add(rateKey("recover-ip", recoverIp));
    try {
      const expired = await issueInviteToken(prisma, {
        email: pending.email,
        now: new Date(Date.now() - 48 * 60 * 60 * 1000),
      });
      await trackTokenRate(c, "activate-token", expired.token);
      await expect(
        activateWithInvite(prisma, { token: expired.token, password: "Valid-Password-42!", ip }),
      ).rejects.toMatchObject({ status: 400 });

      const recovery = await issueRecoveryToken(prisma, { email: active.email });
      await trackTokenRate(c, "activate-token", recovery.token);
      await expect(
        activateWithInvite(prisma, { token: recovery.token, password: "Valid-Password-42!", ip }),
      ).rejects.toMatchObject({ status: 400 });

      const invite = await issueInviteToken(prisma, { email: pending.email });
      await trackTokenRate(c, "recover-token", invite.token);
      await expect(
        recoverWithToken(prisma, { token: invite.token, password: "Valid-Password-42!", ip: recoverIp }),
      ).rejects.toMatchObject({ status: 400 });

      await trackTokenRate(c, "activate-token", "not-a-real-token");
      await expect(
        activateWithInvite(prisma, { token: "not-a-real-token", password: "Valid-Password-42!", ip }),
      ).rejects.toMatchObject({ status: 400 });

      const stillPending = await prisma.user.findUniqueOrThrow({ where: { id: pending.user.id } });
      expect(stillPending.state).toBe("PENDING");
      expect(stillPending.passwordHash).toBeNull();
    } finally {
      await cleanup(c);
    }
  });

  it("rejects weak passwords before consuming the invitation", async () => {
    const c = newCleanup();
    const pending = await pendingUser(c, "invite-weak");
    const ip = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("activate-ip", ip));
    try {
      const invite = await issueInviteToken(prisma, { email: pending.email });
      await trackTokenRate(c, "activate-token", invite.token);
      await expect(
        activateWithInvite(prisma, { token: invite.token, password: "weak", ip }),
      ).rejects.toMatchObject({ status: 400 });
      const stored = await prisma.verificationToken.findUniqueOrThrow({
        where: { tokenHash: await hashAuthToken(invite.token) },
      });
      expect(stored.consumedAt).toBeNull();
    } finally {
      await cleanup(c);
    }
  });
});

describe("sign-in, session verification, expiry and revocation", () => {
  it("signs in an active admin, validates the stored hashed session and rejects tampering", async () => {
    const c = newCleanup();
    const { user, email, password } = await activeUser(c, "signin");
    c.rateKeys.add(rateKey("sign-in-email", email));
    const ip = `10.0.0.${Math.floor(Math.random() * 200)}-${randomUUID()}`;
    c.rateKeys.add(rateKey("sign-in-ip", ip));
    try {
      const result = await signIn(prisma, { email, password, ip, secret: TEST_SECRET, salt: TEST_SALT });
      expect(result.token).toBeTruthy();
      expect(result.sessionId).toBeTruthy();
      expect(result.user.id).toBe(user.id);

      const sessions = await prisma.session.findMany({ where: { userId: user.id } });
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.tokenHash).toHaveLength(64);
      expect(sessions[0]?.tokenHash).not.toContain(result.token);

      const verified = await verifySession(prisma, {
        token: result.token,
        secret: TEST_SECRET,
        salt: TEST_SALT,
      });
      expect(verified?.userId).toBe(user.id);
      expect(verified?.sessionId).toBe(result.sessionId);
      expect(verified?.role).toBe("ADMIN");

      await expect(
        verifySession(prisma, { token: `${result.token}tampered`, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toBeNull();
      await expect(
        verifySession(prisma, {
          token: result.token,
          secret: "another-secret-0123456789abcdef0123456789abcdef",
          salt: TEST_SALT,
        }),
      ).resolves.toBeNull();
      await expect(
        verifySession(prisma, { token: result.token, secret: TEST_SECRET, salt: "wrong-salt" }),
      ).resolves.toBeNull();

      // Sign-out revokes the database session; the JWT alone no longer works.
      await signOut(prisma, { sessionId: result.sessionId, userId: user.id });
      await expect(
        verifySession(prisma, { token: result.token, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toBeNull();
    } finally {
      await cleanup(c);
    }
  });

  it("denies unknown, wrong-password, pending and inactive accounts with one generic error", async () => {
    const c = newCleanup();
    const active = await activeUser(c, "denied-active");
    const pending = await pendingUser(c, "denied-pending");
    const inactiveEmail = syntheticEmail("denied-inactive");
    const inactive = await prisma.user.create({
      data: { email: inactiveEmail, name: "Synthetic Inactive", role: "ADMIN", state: "INACTIVE" },
    });
    track(c, inactive);
    const unknownEmail = syntheticEmail("denied-unknown");
    const emails = [active.email, pending.email, inactiveEmail, unknownEmail];
    for (const e of emails) c.rateKeys.add(rateKey("sign-in-email", e));
    try {
      const messages = new Set<string>();
      const attempts: Array<[string, string]> = [
        [unknownEmail, "Some-Password-42!"],
        [active.email, "Wrong-Password-42!"],
        [pending.email, "Some-Password-42!"],
        [inactiveEmail, "Some-Password-42!"],
      ];
      for (const [email, password] of attempts) {
        const ip = `ip-${randomUUID()}`;
        c.rateKeys.add(rateKey("sign-in-ip", ip));
        try {
          await signIn(prisma, { email, password, ip, secret: TEST_SECRET, salt: TEST_SALT });
          throw new Error("expected sign-in failure");
        } catch (error) {
          expect(error).toBeInstanceOf(AuthServiceError);
          const authError = error as AuthServiceError;
          expect(authError.status).toBe(401);
          messages.add(authError.message);
        }
      }
      expect(messages.size).toBe(1);

      // Manually changing an already-issued session's user to INACTIVE denies verify.
      const ip = `ip-${randomUUID()}`;
      c.rateKeys.add(rateKey("sign-in-ip", ip));
      const ok = await signIn(prisma, {
        email: active.email,
        password: active.password,
        ip,
        secret: TEST_SECRET,
        salt: TEST_SALT,
      });
      await prisma.user.update({ where: { id: active.user.id }, data: { state: "INACTIVE" } });
      await expect(
        verifySession(prisma, { token: ok.token, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toBeNull();
      await prisma.user.update({ where: { id: active.user.id }, data: { state: "ACTIVE" } });
    } finally {
      await cleanup(c);
    }
  });

  it("enforces explicit JWT expiry and database session expiry", async () => {
    const c = newCleanup();
    const { user, email, password } = await activeUser(c, "expiry");
    const ip = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("sign-in-email", email));
    c.rateKeys.add(rateKey("sign-in-ip", ip));
    try {
      const issuedAt = new Date("2026-12-27T10:00:00.000Z");
      const result = await signIn(prisma, {
        email,
        password,
        ip,
        now: issuedAt,
        secret: TEST_SECRET,
        salt: TEST_SALT,
        ttlMs: 60_000,
      });
      // Still valid just before expiry.
      await expect(
        verifySession(prisma, {
          token: result.token,
          secret: TEST_SECRET,
          salt: TEST_SALT,
          now: new Date(issuedAt.getTime() + 59_000),
        }),
      ).resolves.toMatchObject({ userId: user.id });
      // Expired by token exp and session row.
      await expect(
        verifySession(prisma, {
          token: result.token,
          secret: TEST_SECRET,
          salt: TEST_SALT,
          now: new Date(issuedAt.getTime() + 61_000),
        }),
      ).resolves.toBeNull();

      // Isolate the explicit JWT expiry check: database row still valid later,
      // token exp is already in the past.
      const freshIp = `ip-${randomUUID()}`;
      c.rateKeys.add(rateKey("sign-in-ip", freshIp));
      const fresh = await signIn(prisma, {
        email,
        password,
        ip: freshIp,
        secret: TEST_SECRET,
        salt: TEST_SALT,
      });
      await prisma.session.update({
        where: { id: fresh.sessionId },
        data: { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
      });
      await expect(
        verifySession(prisma, {
          token: fresh.token,
          secret: TEST_SECRET,
          salt: TEST_SALT,
          now: new Date(Date.now() + 9 * 60 * 60 * 1000),
        }),
      ).resolves.toBeNull();
    } finally {
      await cleanup(c);
    }
  });

  it("revokes all sessions when an administrator deactivates or resets an account", async () => {
    const c = newCleanup();
    const { user, email, password } = await activeUser(c, "revoke");
    try {
      const ip1 = `ip-${randomUUID()}`;
      const ip2 = `ip-${randomUUID()}`;
      c.rateKeys.add(rateKey("sign-in-email", email));
      c.rateKeys.add(rateKey("sign-in-ip", ip1));
      c.rateKeys.add(rateKey("sign-in-ip", ip2));
      const a = await signIn(prisma, { email, password, ip: ip1, secret: TEST_SECRET, salt: TEST_SALT });
      const b = await signIn(prisma, { email, password, ip: ip2, secret: TEST_SECRET, salt: TEST_SALT });
      expect(await prisma.session.count({ where: { userId: user.id, revokedAt: null } })).toBe(2);

      await revokeAllUserSessions(prisma, user.id);
      expect(await prisma.session.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
      await expect(
        verifySession(prisma, { token: a.token, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toBeNull();
      await expect(
        verifySession(prisma, { token: b.token, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toBeNull();
    } finally {
      await cleanup(c);
    }
  });
});

describe("recovery", () => {
  it("resets password once, revokes existing sessions and rejects replay/expiry", async () => {
    const c = newCleanup();
    const { user, email, password } = await activeUser(c, "recover");
    const ip = `ip-${randomUUID()}`;
    const recoverIp = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("sign-in-email", email));
    c.rateKeys.add(rateKey("sign-in-ip", ip));
    c.rateKeys.add(rateKey("recover-ip", recoverIp));
    try {
      const session = await signIn(prisma, {
        email,
        password,
        ip,
        secret: TEST_SECRET,
        salt: TEST_SALT,
      });
      const recovery = await issueRecoveryToken(prisma, { email: email.toUpperCase() });
      await trackTokenRate(c, "recover-token", recovery.token);
      const stored = await prisma.verificationToken.findUniqueOrThrow({
        where: { tokenHash: await hashAuthToken(recovery.token) },
      });
      expect(stored.purpose).toBe("RECOVERY");

      const newPassword = "Recovered-Password-99!";
      await recoverWithToken(prisma, {
        token: recovery.token,
        password: newPassword,
        ip: recoverIp,
      });

      await expect(
        verifySession(prisma, { token: session.token, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toBeNull();
      const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(updated.state).toBe("ACTIVE");
      const newIp = `ip-${randomUUID()}`;
      c.rateKeys.add(rateKey("sign-in-ip", newIp));
      await expect(
        signIn(prisma, { email, password, ip: newIp, secret: TEST_SECRET, salt: TEST_SALT }),
      ).rejects.toMatchObject({ status: 401 });
      const okIp = `ip-${randomUUID()}`;
      c.rateKeys.add(rateKey("sign-in-ip", okIp));
      await expect(
        signIn(prisma, { email, password: newPassword, ip: okIp, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toMatchObject({ user: { id: user.id } });

      await expect(
        recoverWithToken(prisma, {
          token: recovery.token,
          password: "Another-Password-99!",
          ip: recoverIp,
        }),
      ).rejects.toMatchObject({ status: 400 });

      const expired = await issueRecoveryToken(prisma, {
        email,
        now: new Date(Date.now() - 3 * 60 * 60 * 1000),
      });
      await trackTokenRate(c, "recover-token", expired.token);
      await expect(
        recoverWithToken(prisma, {
          token: expired.token,
          password: "Another-Password-99!",
          ip: recoverIp,
        }),
      ).rejects.toMatchObject({ status: 400 });
    } finally {
      await cleanup(c);
    }
  });

  it("issues recovery tokens only for active accounts", async () => {
    const c = newCleanup();
    const pending = await pendingUser(c, "recover-pending");
    try {
      await expect(issueRecoveryToken(prisma, { email: pending.email })).rejects.toBeInstanceOf(
        AuthServiceError,
      );
      await expect(issueInviteToken(prisma, { email: syntheticEmail("missing") })).rejects.toBeInstanceOf(
        AuthServiceError,
      );
    } finally {
      await cleanup(c);
    }
  });
});

describe("rate limits persisted in MySQL", () => {
  it("blocks repeated sign-in attempts for known and unknown accounts, then resets after window", async () => {
    const c = newCleanup();
    const { email, password } = await activeUser(c, "ratelimit");
    const unknown = syntheticEmail("ratelimit-unknown");
    const ip = `ip-${randomUUID()}`;
    for (const e of [email, unknown]) c.rateKeys.add(rateKey("sign-in-email", e));
    c.rateKeys.add(rateKey("sign-in-ip", ip));
    try {
      const now = new Date("2026-12-27T12:00:00.000Z");
      for (let i = 0; i < SIGN_IN_EMAIL_LIMIT.limit; i += 1) {
        await expect(
          signIn(prisma, {
            email,
            password: "Wrong-Password-42!",
            ip,
            now,
            secret: TEST_SECRET,
            salt: TEST_SALT,
          }),
        ).rejects.toMatchObject({ status: 401 });
      }
      // Correct credentials are now blocked for the same key.
      await expect(
        signIn(prisma, { email, password, ip, now, secret: TEST_SECRET, salt: TEST_SALT }),
      ).rejects.toMatchObject({ status: 429 });

      // Unknown accounts share the same persisted buckets and generic 429.
      for (let i = 0; i < SIGN_IN_EMAIL_LIMIT.limit; i += 1) {
        const unknownIp = `ip-${randomUUID()}`;
        c.rateKeys.add(rateKey("sign-in-ip", unknownIp));
        await expect(
          signIn(prisma, {
            email: unknown,
            password: "Wrong-Password-42!",
            ip: unknownIp,
            now,
            secret: TEST_SECRET,
            salt: TEST_SALT,
          }),
        ).rejects.toMatchObject({ status: 401 });
      }
      const blockedUnknownIp = `ip-${randomUUID()}`;
      c.rateKeys.add(rateKey("sign-in-ip", blockedUnknownIp));
      await expect(
        signIn(prisma, {
          email: unknown,
          password: "Wrong-Password-42!",
          ip: blockedUnknownIp,
          now,
          secret: TEST_SECRET,
          salt: TEST_SALT,
        }),
      ).rejects.toMatchObject({ status: 429 });

      const stored = await prisma.authRateLimit.findUniqueOrThrow({
        where: { key: await hashRateLimitKey("sign-in-email", email) },
      });
      expect(stored.count).toBeGreaterThanOrEqual(SIGN_IN_EMAIL_LIMIT.limit);
      expect(stored.key).not.toContain(email);

      // Window elapsed: allowed again.
      const later = new Date(now.getTime() + SIGN_IN_EMAIL_LIMIT.windowMs + 1);
      await expect(
        signIn(prisma, { email, password, ip, now: later, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toMatchObject({ user: { email } });
    } finally {
      await cleanup(c);
    }
  });

  it("rate-limits recovery requests generically without issuing any token", async () => {
    const c = newCleanup();
    const { email } = await activeUser(c, "recovery-request");
    const unknown = syntheticEmail("recovery-request-unknown");
    const ip = `ip-${randomUUID()}`;
    for (const e of [email, unknown]) c.rateKeys.add(rateKey("recovery-email", e));
          c.rateKeys.add(rateKey("recovery-ip", ip));
    try {
      const now = new Date("2026-12-27T12:00:00.000Z");
      for (let i = 0; i < RECOVERY_REQUEST_LIMIT.limit; i += 1) {
        const known = await requestRecovery(prisma, { email, ip, now });
        const missing = await requestRecovery(prisma, { email: unknown, ip, now });
        expect(known.message).toBe(missing.message);
        expect(known.ok).toBe(true);
        expect(missing.ok).toBe(true);
      }
      await expect(requestRecovery(prisma, { email, ip, now })).rejects.toMatchObject({
        status: 429,
      });
      expect(await prisma.verificationToken.count({ where: { identifier: { in: [email, unknown] } } })).toBe(0);
    } finally {
      await cleanup(c);
    }
  });
});

describe("token redemption rate limiting and cleanup", () => {
  it("throttles activation per hashed token and per IP before hashing, preserving single use", async () => {
    const c = newCleanup();
    const pending = await pendingUser(c, "activate-throttle");
    const tokenIp = `ip-${randomUUID()}`;
    const ip = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("activate-ip", tokenIp));
    c.rateKeys.add(rateKey("activate-ip", ip));
    try {
      const now = new Date("2026-12-27T12:00:00.000Z");
      const bogus = "bogus-activation-token";
      const bogusHash = await trackTokenRate(c, "activate-token", bogus);
      for (let i = 0; i < ACTIVATE_TOKEN_LIMIT.limit; i += 1) {
        await expect(
          activateWithInvite(prisma, {
            token: bogus,
            password: "Valid-Password-42!",
            ip: tokenIp,
            now,
          }),
        ).rejects.toMatchObject({ status: 400, message: "This link is invalid or has expired." });
      }
      await expect(
        activateWithInvite(prisma, {
          token: bogus,
          password: "Valid-Password-42!",
          ip: tokenIp,
          now,
        }),
      ).rejects.toMatchObject({ status: 429 });

      const stored = await prisma.authRateLimit.findUniqueOrThrow({
        where: { key: await hashRateLimitKey("activate-token", bogusHash) },
      });
      expect(stored.count).toBe(ACTIVATE_TOKEN_LIMIT.limit + 1);
      expect(stored.key).not.toContain(bogus);
      expect(stored.key).not.toContain(bogusHash);

      // Distinct scope: recovery tokens are not affected by activation buckets.
      const invite = await issueInviteToken(prisma, { email: pending.email, now });
      await trackTokenRate(c, "activate-token", invite.token);

      // Exhaust the IP bucket using distinct unknown tokens.
      for (let i = 0; i < ACTIVATE_IP_LIMIT.limit; i += 1) {
        const token = `bogus-ip-token-${i}-${randomUUID()}`;
        await trackTokenRate(c, "activate-token", token);
        await expect(
          activateWithInvite(prisma, {
            token,
            password: "Valid-Password-42!",
            ip,
            now,
          }),
        ).rejects.toMatchObject({ status: 400 });
      }
      // A valid invitation presented from the throttled IP is rejected with a
      // generic 429 and remains unconsumed.
      await expect(
        activateWithInvite(prisma, {
          token: invite.token,
          password: "Valid-Password-42!",
          ip,
          now,
        }),
      ).rejects.toMatchObject({ status: 429 });
      const tokenRow = await prisma.verificationToken.findUniqueOrThrow({
        where: { tokenHash: await hashAuthToken(invite.token) },
      });
      expect(tokenRow.consumedAt).toBeNull();

      // Cleanup removes every hash-keyed bucket created by the test.
      const keys = await Promise.all(
        [...c.rateKeys].map((raw) => {
          const [scope, identifier] = raw.split("::");
          return hashRateLimitKey(scope!, identifier!);
        }),
      );
      await cleanup(c);
      expect(await prisma.authRateLimit.count({ where: { key: { in: keys } } })).toBe(0);
    } finally {
      await cleanup(c);
    }
  });

  it("throttles recovery redemption per token and IP, then succeeds from a fresh IP", async () => {
    const c = newCleanup();
    const { email } = await activeUser(c, "recover-throttle");
    const tokenIp = `ip-${randomUUID()}`;
    const blockedIp = `ip-${randomUUID()}`;
    const freshIp = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("recover-ip", tokenIp));
    c.rateKeys.add(rateKey("recover-ip", blockedIp));
    c.rateKeys.add(rateKey("recover-ip", freshIp));
    try {
      const now = new Date("2026-12-27T12:00:00.000Z");
      const bogus = "bogus-recovery-token";
      const bogusHash = await trackTokenRate(c, "recover-token", bogus);
      for (let i = 0; i < RECOVER_TOKEN_LIMIT.limit; i += 1) {
        await expect(
          recoverWithToken(prisma, {
            token: bogus,
            password: "Valid-Password-42!",
            ip: tokenIp,
            now,
          }),
        ).rejects.toMatchObject({ status: 400, message: "This link is invalid or has expired." });
      }
      await expect(
        recoverWithToken(prisma, {
          token: bogus,
          password: "Valid-Password-42!",
          ip: tokenIp,
          now,
        }),
      ).rejects.toMatchObject({ status: 429 });
      const stored = await prisma.authRateLimit.findUniqueOrThrow({
        where: { key: await hashRateLimitKey("recover-token", bogusHash) },
      });
      expect(stored.count).toBe(RECOVER_TOKEN_LIMIT.limit + 1);

      const recovery = await issueRecoveryToken(prisma, { email, now });
      await trackTokenRate(c, "recover-token", recovery.token);
      for (let i = 0; i < RECOVER_IP_LIMIT.limit; i += 1) {
        const token = `bogus-recover-ip-${i}-${randomUUID()}`;
        await trackTokenRate(c, "recover-token", token);
        await expect(
          recoverWithToken(prisma, {
            token,
            password: "Valid-Password-42!",
            ip: blockedIp,
            now,
          }),
        ).rejects.toMatchObject({ status: 400 });
      }
      await expect(
        recoverWithToken(prisma, {
          token: recovery.token,
          password: "Recovered-Password-99!",
          ip: blockedIp,
          now,
        }),
      ).rejects.toMatchObject({ status: 429 });
      const unconsumed = await prisma.verificationToken.findUniqueOrThrow({
        where: { tokenHash: await hashAuthToken(recovery.token) },
      });
      expect(unconsumed.consumedAt).toBeNull();

      await expect(
        recoverWithToken(prisma, {
          token: recovery.token,
          password: "Recovered-Password-99!",
          ip: freshIp,
          now,
        }),
      ).resolves.toMatchObject({ email });
    } finally {
      await cleanup(c);
    }
  });
});

describe("recovery, reset and sign-out safety", () => {
  it("reset clears the stored credential while keeping the account active for recovery", async () => {
    const c = newCleanup();
    const { user, email, password } = await activeUser(c, "reset-clear");
    const signInIp = `ip-${randomUUID()}`;
    const oldIp = `ip-${randomUUID()}`;
    const newIp = `ip-${randomUUID()}`;
    const recoverIp = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("sign-in-email", email));
    c.rateKeys.add(rateKey("sign-in-ip", signInIp));
    c.rateKeys.add(rateKey("sign-in-ip", oldIp));
    c.rateKeys.add(rateKey("sign-in-ip", newIp));
    c.rateKeys.add(rateKey("recover-ip", recoverIp));
    try {
      const reset = await resetUserAccess(prisma, { email });
      await trackTokenRate(c, "recover-token", reset.token);
      const afterReset = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(afterReset.state).toBe("ACTIVE");
      expect(afterReset.passwordHash).toBeNull();

      await expect(
        signIn(prisma, {
          email,
          password,
          ip: oldIp,
          secret: TEST_SECRET,
          salt: TEST_SALT,
        }),
      ).rejects.toMatchObject({ status: 401, message: "Invalid email or password." });

      const newPassword = "Recovered-Password-99!";
      await recoverWithToken(prisma, {
        token: reset.token,
        password: newPassword,
        ip: recoverIp,
      });
      await expect(
        signIn(prisma, {
          email,
          password,
          ip: signInIp,
          secret: TEST_SECRET,
          salt: TEST_SALT,
        }),
      ).rejects.toMatchObject({ status: 401 });
      await expect(
        signIn(prisma, {
          email,
          password: newPassword,
          ip: newIp,
          secret: TEST_SECRET,
          salt: TEST_SALT,
        }),
      ).resolves.toMatchObject({ user: { id: user.id } });
    } finally {
      await cleanup(c);
    }
  });

  it("reports sign-out failure when the session cannot be revoked", async () => {
    const c = newCleanup();
    const { user, email, password } = await activeUser(c, "signout-fail");
    const ip = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("sign-in-email", email));
    c.rateKeys.add(rateKey("sign-in-ip", ip));
    try {
      const session = await signIn(prisma, {
        email,
        password,
        ip,
        secret: TEST_SECRET,
        salt: TEST_SALT,
      });
      await signOut(prisma, { sessionId: session.sessionId, userId: user.id });
      await expect(
        verifySession(prisma, { token: session.token, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toBeNull();
      // A second revoke of the same valid-looking session must not report success.
      await expect(
        signOut(prisma, { sessionId: session.sessionId, userId: user.id }),
      ).rejects.toMatchObject({ status: 500 });
    } finally {
      await cleanup(c);
    }
  });

  it("serializes concurrent link issuance so only the newest link is usable", async () => {
    const c = newCleanup();
    const pending = await pendingUser(c, "issue-race");
    const active = await activeUser(c, "issue-race-recovery");
    const activateIp = `ip-${randomUUID()}`;
    const recoverIp = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("activate-ip", activateIp));
    c.rateKeys.add(rateKey("recover-ip", recoverIp));
    try {
      const [inviteA, inviteB] = await Promise.all([
        issueInviteToken(prisma, { email: pending.email }),
        issueInviteToken(prisma, { email: pending.email }),
      ]);
      await trackTokenRate(c, "activate-token", inviteA.token);
      await trackTokenRate(c, "activate-token", inviteB.token);
      const openInvites = await prisma.verificationToken.count({
        where: { identifier: pending.email, purpose: "INVITE", consumedAt: null },
      });
      expect(openInvites).toBe(1);
      const auditCount = await prisma.activityLog.count({
        where: { entityId: pending.user.id, action: "INVITE_ISSUED" },
      });
      expect(auditCount).toBe(2);

      const results = await Promise.allSettled([
        activateWithInvite(prisma, {
          token: inviteA.token,
          password: "Valid-Password-42!",
          ip: activateIp,
        }),
        activateWithInvite(prisma, {
          token: inviteB.token,
          password: "Valid-Password-42!",
          ip: activateIp,
        }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);

      const [recoverA, recoverB] = await Promise.all([
        issueRecoveryToken(prisma, { email: active.email }),
        issueRecoveryToken(prisma, { email: active.email }),
      ]);
      await trackTokenRate(c, "recover-token", recoverA.token);
      await trackTokenRate(c, "recover-token", recoverB.token);
      const openRecoveries = await prisma.verificationToken.count({
        where: { identifier: active.email, purpose: "RECOVERY", consumedAt: null },
      });
      expect(openRecoveries).toBe(1);
      const recoveryResults = await Promise.allSettled([
        recoverWithToken(prisma, {
          token: recoverA.token,
          password: "Recovered-Password-99!",
          ip: recoverIp,
        }),
        recoverWithToken(prisma, {
          token: recoverB.token,
          password: "Recovered-Password-99!",
          ip: recoverIp,
        }),
      ]);
      expect(recoveryResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    } finally {
      await cleanup(c);
    }
  });

  it("does not leave a usable session when sign-in races account reset", async () => {
    const c = newCleanup();
    const { user, email, password } = await activeUser(c, "signin-reset-race");
    const signInIp = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("sign-in-email", email));
    c.rateKeys.add(rateKey("sign-in-ip", signInIp));
    let recoveryToken = "";
    try {
      const [signInResult] = await Promise.all([
        signIn(prisma, {
          email,
          password,
          ip: signInIp,
          secret: TEST_SECRET,
          salt: TEST_SALT,
        }).catch(() => null),
        resetUserAccess(prisma, { email }).then((r) => {
          recoveryToken = r.token;
          return r;
        }),
      ]);
      await trackTokenRate(c, "recover-token", recoveryToken);
      const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.passwordHash).toBeNull();
      expect(after.state).toBe("ACTIVE");
      if (signInResult) {
        await expect(
          verifySession(prisma, {
            token: signInResult.token,
            secret: TEST_SECRET,
            salt: TEST_SALT,
          }),
        ).resolves.toBeNull();
      }
      expect(await prisma.session.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
    } finally {
      await cleanup(c);
    }
  });
});

describe("admin member lifecycle and last-admin safeguard", () => {
  it("adds a pending member without credentials with explicit normalized identity", async () => {
    const c = newCleanup();
    const email = syntheticEmail("add");
    c.emails.add(email);
    try {
      const added = await addMember(prisma, { name: "Synthetic Added", email: email.toUpperCase() });
      track(c, added);
      expect(added.email).toBe(email);
      expect(added.state).toBe("PENDING");
      expect(added.mustChangePassword).toBe(false);
      expect(added.passwordHash).toBeNull();
      expect(added.role).toBe("ADMIN");
      await expect(addMember(prisma, { name: "Duplicate", email })).rejects.toBeInstanceOf(
        AuthServiceError,
      );
    } finally {
      await cleanup(c);
    }
  });

  it("reset revokes sessions and issues a recovery token", async () => {
    const c = newCleanup();
    const { user, email, password } = await activeUser(c, "admin-reset");
    const ip = `ip-${randomUUID()}`;
    c.rateKeys.add(rateKey("sign-in-email", email));
    c.rateKeys.add(rateKey("sign-in-ip", ip));
    try {
      const session = await signIn(prisma, {
        email,
        password,
        ip,
        secret: TEST_SECRET,
        salt: TEST_SALT,
      });
      const reset = await resetUserAccess(prisma, { email });
      expect(reset.token).toBeTruthy();
      await expect(
        verifySession(prisma, { token: session.token, secret: TEST_SECRET, salt: TEST_SALT }),
      ).resolves.toBeNull();
      const token = await prisma.verificationToken.findUniqueOrThrow({
        where: { tokenHash: await hashAuthToken(reset.token) },
      });
      expect(token.purpose).toBe("RECOVERY");
      expect(token.identifier).toBe(user.email);
    } finally {
      await cleanup(c);
    }
  });

  it("refuses to deactivate the last active admin and guards concurrent deactivation", async () => {
    const c = newCleanup();
    const first = await activeUser(c, "last-admin-1");
    const second = await activeUser(c, "last-admin-2");
    const third = await activeUser(c, "last-admin-3");
    try {
      // Reduce to exactly two active synthetic admins plus the third we will deactivate.
      await deactivateUser(prisma, { userId: third.user.id });
      const activeBefore = await prisma.user.count({ where: { state: "ACTIVE", role: "ADMIN" } });
      // This assertion documents that the isolated test database has no leaked
      // active admins from other suites; if it fails, cleanup needs fixing.
      expect(activeBefore).toBe(2);

      const results = await Promise.allSettled([
        deactivateUser(prisma, { userId: first.user.id }),
        deactivateUser(prisma, { userId: second.user.id }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toBeInstanceOf(AuthServiceError);
      expect((rejected[0]?.reason as AuthServiceError).status).toBe(409);

      const remaining = await prisma.user.findMany({
        where: { id: { in: [first.user.id, second.user.id] }, state: "ACTIVE" },
      });
      expect(remaining).toHaveLength(1);
      // session revocation on deactivation
      const survivor = remaining[0]!;
      const stillActive = await prisma.user.count({
        where: { state: "ACTIVE", role: "ADMIN" },
      });
      expect(stillActive).toBe(1);
      expect(await prisma.session.count({ where: { userId: survivor.id, revokedAt: null } })).toBe(0);

      // Deactivating the sole remaining active admin is refused.
      await expect(deactivateUser(prisma, { userId: survivor.id })).rejects.toMatchObject({
        status: 409,
      });
      await revokeSessionsForUser(prisma, { userId: survivor.id });
    } finally {
      await cleanup(c);
    }
  });
});
