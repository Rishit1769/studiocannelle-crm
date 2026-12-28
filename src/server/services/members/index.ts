import { z } from "zod";
import { getAppBaseUrl } from "@/server/auth/config";
import { verifyPassword } from "@/server/auth/password";
import { consumeRateLimit } from "@/server/auth/rate-limit";
import {
  addMember, AuthServiceError, deactivateUser, issueInviteToken, issueRecoveryToken, resetUserAccess, revokeSessionsForUser,
} from "@/server/auth/service";
import type { AuthDb } from "@/server/auth/session";
import { WorkError, type Actor } from "@/server/services/work/common";

export const MEMBER_ACTIONS = ["invite", "recovery", "reset", "deactivate", "reactivate", "revoke-sessions"] as const;
export type MemberAction = (typeof MEMBER_ACTIONS)[number];

const password = z.string().min(1).max(256);
export const addMemberSchema = z.strictObject({ name: z.string().trim().min(1).max(120), email: z.email().max(190), password });
export const memberActionSchema = z.strictObject({ password });

export const listMembers = async (db: AuthDb) => ({
  items: await db.user.findMany({
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, name: true, email: true, state: true },
  }),
});

/** Account changes need the signed-in person's password again. */
async function confirm(db: AuthDb, actor: Actor, given: string) {
  const rate = await consumeRateLimit(db, { scope: "member-admin", identifier: actor.userId, limit: 10, windowMs: 15 * 60_000 });
  if (!rate.allowed) throw new WorkError(429, "RATE_LIMITED", "Too many attempts. Try again later.");
  const user = await db.user.findUnique({ where: { id: actor.userId } });
  if (!user?.passwordHash || !(await verifyPassword(given, user.passwordHash))) {
    throw new WorkError(403, "INVALID_PASSWORD", "Password verification failed.");
  }
}

const link = (kind: "activate" | "recover", issued: { token: string; expiresAt: Date }) => ({
  link: `${getAppBaseUrl()}/${kind}?token=${encodeURIComponent(issued.token)}`,
  expiresAt: issued.expiresAt,
});

async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AuthServiceError) throw new WorkError(error.status, "MEMBER_ERROR", error.message);
    throw error;
  }
}

export async function createMember(db: AuthDb, actor: Actor, input: z.infer<typeof addMemberSchema>) {
  await confirm(db, actor, input.password);
  return translate(async () => {
    const user = await addMember(db, { name: input.name, email: input.email, actorId: actor.userId });
    return link("activate", await issueInviteToken(db, { email: user.email, actorId: actor.userId }));
  });
}

export async function actOnMember(db: AuthDb, actor: Actor, userId: string, action: MemberAction, given: string) {
  await confirm(db, actor, given);
  return translate(async () => {
    const user = await db.user.findUnique({ where: { id: userId } });
    if (!user) throw new WorkError(404, "NOT_FOUND", "Member not found.");
    const who = { email: user.email as string, actorId: actor.userId };
    switch (action) {
      case "invite":
        return link("activate", await issueInviteToken(db, who));
      case "recovery":
        return link("recover", await issueRecoveryToken(db, who));
      case "reset":
        return link("recover", await resetUserAccess(db, who));
      case "deactivate":
        await deactivateUser(db, { userId, actorId: actor.userId });
        return { ok: true };
      case "revoke-sessions":
        return { revoked: await revokeSessionsForUser(db, { userId, actorId: actor.userId }) };
      case "reactivate": {
        // Returns the account to pending: the old password is discarded and a new invitation is issued.
        const result = await db.user.updateMany({
          where: { id: userId, state: "INACTIVE" },
          data: { state: "PENDING", passwordHash: null, activatedAt: null, version: { increment: 1 } },
        });
        if (result.count !== 1) throw new WorkError(409, "MEMBER_ERROR", "Only inactive accounts can be reactivated.");
        await db.activityLog.create({
          data: { actorId: actor.userId, entityType: "User", entityId: userId, action: "MEMBER_REACTIVATED" },
        });
        return link("activate", await issueInviteToken(db, who));
      }
    }
  });
}
