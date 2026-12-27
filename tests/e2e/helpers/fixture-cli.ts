import { createNodePrismaClient } from "../../../src/server/db/node-client";
import { getTestDatabaseUrl } from "../../integration/helpers/test-db";
import { generateOpaqueToken, hashAuthToken } from "../../../src/server/auth/tokens";
import { hashPassword } from "../../../src/server/auth/password";

/**
 * Small controlled fixture runner for isolated browser tests. Runs under tsx so
 * the generated Node Prisma client can load as ESM. Only touches the guarded
 * `_test` database via getTestDatabaseUrl(); never prints credentials or tokens.
 */

type Payload = Record<string, unknown>;

function requireString(payload: Payload, key: string): string {
  const value = payload[key];
  if (typeof value !== "string" || !value) throw new Error(`Missing ${key}`);
  return value;
}

async function main(): Promise<unknown> {
  const command = process.argv[2];
  const payload = JSON.parse(process.argv[3] ?? "{}") as Payload;
  const prisma = createNodePrismaClient(getTestDatabaseUrl());
  try {
    switch (command) {
      case "create-user": {
        const state = requireString(payload, "state");
        const password = typeof payload.password === "string" ? payload.password : undefined;
        const user = await prisma.user.create({
          data: {
            email: requireString(payload, "email"),
            name: requireString(payload, "name"),
            role: "ADMIN",
            state: state as "PENDING" | "ACTIVE" | "INACTIVE",
            ...(password
              ? { passwordHash: await hashPassword(password), activatedAt: new Date() }
              : {}),
          },
        });
        return { id: user.id, email: user.email };
      }
      case "create-invite": {
        const email = requireString(payload, "email");
        const token = generateOpaqueToken();
        const tokenHash = await hashAuthToken(token);
        await prisma.verificationToken.create({
          data: {
            identifier: email,
            purpose: "INVITE",
            tokenHash,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        });
        return { token, tokenHash };
      }
      case "get-user": {
        const user = await prisma.user.findUniqueOrThrow({
          where: { id: requireString(payload, "id") },
        });
        return {
          state: user.state,
          activated: user.activatedAt !== null,
          hasPasswordHash: user.passwordHash !== null,
        };
      }
      case "token-summary": {
        const tokens = await prisma.verificationToken.findMany({
          where: {
            identifier: requireString(payload, "identifier"),
            purpose: requireString(payload, "purpose") as "INVITE" | "RECOVERY",
          },
          select: { consumedAt: true },
        });
        return {
          total: tokens.length,
          unconsumed: tokens.filter((t) => t.consumedAt === null).length,
        };
      }
      case "session-summary": {
        const sessions = await prisma.session.findMany({
          where: { userId: requireString(payload, "userId") },
          select: { revokedAt: true },
        });
        return {
          total: sessions.length,
          revoked: sessions.filter((s) => s.revokedAt !== null).length,
          active: sessions.filter((s) => s.revokedAt === null).length,
        };
      }
      case "rate-key-count": {
        const keys = Array.isArray(payload.keys) ? (payload.keys as string[]) : [];
        const count = keys.length
          ? await prisma.authRateLimit.count({ where: { key: { in: keys } } })
          : 0;
        return { count };
      }
      case "cleanup": {
        const userIds = Array.isArray(payload.userIds) ? (payload.userIds as string[]) : [];
        const emails = Array.isArray(payload.emails) ? (payload.emails as string[]) : [];
        const rateKeys = Array.isArray(payload.rateKeys) ? (payload.rateKeys as string[]) : [];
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
        const remainingRateKeys = rateKeys.length
          ? await prisma.authRateLimit.count({ where: { key: { in: rateKeys } } })
          : 0;
        return { ok: true, remainingRateKeys };
      }
      default:
        throw new Error(`Unknown fixture command: ${String(command)}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .then((result) => {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "fixture failed"}\n`);
    process.exitCode = 1;
  });
