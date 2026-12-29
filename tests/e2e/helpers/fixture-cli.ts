import { randomUUID } from "node:crypto";
import { createNodePrismaClient } from "../../../src/server/db/node-client";
import { getTestDatabaseUrl } from "../../integration/helpers/test-db";
import { generateOpaqueToken, hashAuthToken } from "../../../src/server/auth/tokens";
import { hashPassword } from "../../../src/server/auth/password";
import { deleteDeliveryRows } from "../../integration/helpers/delivery-cleanup";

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
        // Under the Worker every browser shares one real client IP, so the
        // suite would otherwise exhaust the per-IP sign-in limit. `_test` only.
        if (process.env.E2E_BASE_URL) await prisma.authRateLimit.deleteMany();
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
      case "create-client": {
        const ownerId = requireString(payload, "ownerId");
        const brandName =
          typeof payload.brandName === "string" && payload.brandName.trim()
            ? payload.brandName.trim()
            : `Synthetic Calls Brand ${randomUUID().slice(0, 6)}`;
        const contactName =
          typeof payload.contactName === "string" && payload.contactName.trim()
            ? payload.contactName.trim()
            : "Synthetic Calls Contact";
        const phone = "+91 90000 00000";
        const clientCode = `E2E-${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
        const stage = (typeof payload.stage === "string" ? payload.stage : "NEW") as
          | "NEW"
          | "CONTACTED"
          | "INTERESTED"
          | "DISCOVERY_SCHEDULED"
          | "PROPOSAL_SENT"
          | "NEGOTIATION"
          | "WON"
          | "LOST"
          | "NURTURE";
        const client = await prisma.client.create({
          data: {
            clientCode,
            brandName,
            normalizedBrandName: brandName.toLowerCase(),
            ownerId,
            createdById: ownerId,
            updatedById: ownerId,
            stage,
          },
        });
        const contact = await prisma.contact.create({
          data: {
            clientId: client.id,
            name: contactName,
            phone,
            normalizedPhone: "919000000000",
          },
        });
        await prisma.client.update({
          where: { id: client.id },
          data: { primaryContactId: contact.id },
        });
        return {
          clientId: client.id,
          contactId: contact.id,
          clientCode,
          brandName,
        };
      }
      case "cleanup": {
        const userIds = Array.isArray(payload.userIds) ? (payload.userIds as string[]) : [];
        const emails = Array.isArray(payload.emails) ? (payload.emails as string[]) : [];
        const rateKeys = Array.isArray(payload.rateKeys) ? (payload.rateKeys as string[]) : [];
        const clientIds = Array.isArray(payload.clientIds) ? (payload.clientIds as string[]) : [];
        const importBatchIds = Array.isArray(payload.importBatchIds)
          ? (payload.importBatchIds as string[])
          : [];
        const explicitCallLogIds = Array.isArray(payload.callLogIds)
          ? (payload.callLogIds as string[])
          : [];

        let callLogIds = [...explicitCallLogIds];
        if (clientIds.length || userIds.length) {
          const logs = await prisma.callLog.findMany({
            where: {
              OR: [
                ...(clientIds.length ? [{ clientId: { in: clientIds } }] : []),
                ...(userIds.length ? [{ authorId: { in: userIds } }] : []),
              ],
            },
            select: { id: true },
          });
          callLogIds = [...new Set([...callLogIds, ...logs.map((log) => log.id)])];
        }
        let commentIds: string[] = [];
        if (callLogIds.length || userIds.length) {
          const comments = await prisma.comment.findMany({
            where: {
              OR: [
                ...(callLogIds.length ? [{ callLogId: { in: callLogIds } }] : []),
                ...(userIds.length ? [{ authorId: { in: userIds } }] : []),
              ],
            },
            select: { id: true },
          });
          commentIds = comments.map((comment) => comment.id);
        }

        // FK-safe explicit cleanup order (children before parents).
        if (userIds.length) {
          await prisma.task.deleteMany({ where: { createdById: { in: userIds } } });
          await prisma.event.deleteMany({ where: { createdById: { in: userIds } } });
        }
        if (commentIds.length || userIds.length) {
          await prisma.mention.deleteMany({
            where: {
              OR: [
                ...(commentIds.length ? [{ commentId: { in: commentIds } }] : []),
                ...(userIds.length ? [{ userId: { in: userIds } }] : []),
              ],
            },
          });
        }
        if (commentIds.length) {
          await prisma.comment.deleteMany({ where: { id: { in: commentIds } } });
        }
        if (callLogIds.length || userIds.length) {
          await prisma.noteRead.deleteMany({
            where: {
              OR: [
                ...(callLogIds.length ? [{ callLogId: { in: callLogIds } }] : []),
                ...(userIds.length ? [{ userId: { in: userIds } }] : []),
              ],
            },
          });
        }
        if (clientIds.length || userIds.length) {
          await prisma.callDraft.deleteMany({
            where: {
              OR: [
                ...(clientIds.length ? [{ clientId: { in: clientIds } }] : []),
                ...(userIds.length ? [{ authorId: { in: userIds } }] : []),
              ],
            },
          });
        }
        if (callLogIds.length) {
          await prisma.callLog.deleteMany({ where: { id: { in: callLogIds } } });
        }
        if (clientIds.length || userIds.length) {
          await prisma.stageHistory.deleteMany({
            where: {
              OR: [
                ...(clientIds.length ? [{ clientId: { in: clientIds } }] : []),
                ...(userIds.length ? [{ changedById: { in: userIds } }] : []),
              ],
            },
          });
        }
        if (clientIds.length) {
          await prisma.clientService.deleteMany({ where: { clientId: { in: clientIds } } });
          await prisma.attachment.deleteMany({ where: { clientId: { in: clientIds } } });
          await prisma.client.updateMany({
            where: { id: { in: clientIds } },
            data: { primaryContactId: null },
          });
          await prisma.contact.deleteMany({ where: { clientId: { in: clientIds } } });
          await deleteDeliveryRows(prisma, clientIds);
          await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
        }

        const entityIds = [
          ...new Set([
            ...userIds,
            ...emails,
            ...clientIds,
            ...importBatchIds,
            ...callLogIds,
            ...commentIds,
          ]),
        ];
        if (userIds.length || entityIds.length) {
          await prisma.activityLog.deleteMany({
            where: {
              OR: [
                ...(userIds.length ? [{ actorId: { in: userIds } }] : []),
                ...(entityIds.length ? [{ entityId: { in: entityIds } }] : []),
              ],
            },
          });
        }
        if (userIds.length) {
          await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
        }
        if (emails.length) {
          await prisma.verificationToken.deleteMany({ where: { identifier: { in: emails } } });
        }
        if (rateKeys.length) {
          await prisma.authRateLimit.deleteMany({ where: { key: { in: rateKeys } } });
        }
        if (importBatchIds.length || userIds.length) {
          await prisma.importBatch.deleteMany({ where: { OR: [
            ...(importBatchIds.length ? [{ id: { in: importBatchIds } }] : []),
            ...(userIds.length ? [{ actorId: { in: userIds } }] : []),
          ] } });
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
