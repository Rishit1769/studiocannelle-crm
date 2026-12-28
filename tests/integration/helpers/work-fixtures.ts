import { randomUUID } from "node:crypto";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import { createClient } from "@/server/services/clients";
import { getTestDatabaseUrl, runTestMigrations } from "./test-db";

/** Synthetic users and clients, removed by exact id afterwards. */
export function workFixtures() {
  const url = getTestDatabaseUrl();
  runTestMigrations(url);
  const prisma: NodePrismaClient = createNodePrismaClient(url);
  const userIds: string[] = [];
  const clientIds: string[] = [];

  return {
    prisma,
    async user(extra: Record<string, unknown> = {}) {
      const user = await prisma.user.create({
        data: { email: `it-work-${randomUUID()}@example.test`, name: "Synthetic Member", state: "ACTIVE", ...extra },
      });
      userIds.push(user.id);
      return user;
    },
    async client(ownerId: string, extra: Record<string, unknown> = {}) {
      const { client } = await createClient(prisma, { userId: ownerId }, {
        brandName: `Synthetic ${randomUUID()}`,
        ownerId,
        nextAction: "Call",
        nextActionAt: new Date(Date.now() + 10 * 86_400_000),
        ...extra,
      });
      clientIds.push(client.id);
      return client;
    },
    async cleanup() {
      const clients = { clientId: { in: clientIds } };
      const users = { in: userIds };
      await prisma.workFile.deleteMany({ where: { uploadedById: users } });
      await prisma.task.deleteMany({ where: { OR: [{ createdById: users }, clients] } });
      await prisma.event.deleteMany({ where: { OR: [{ createdById: users }, clients] } });
      await prisma.proposal.deleteMany({ where: clients });
      await prisma.project.deleteMany({ where: clients });
      await prisma.callLog.deleteMany({ where: clients });
      await prisma.callDraft.deleteMany({ where: clients });
      await prisma.stageHistory.deleteMany({ where: clients });
      await prisma.clientService.deleteMany({ where: clients });
      await prisma.client.updateMany({ where: { id: { in: clientIds } }, data: { primaryContactId: null } });
      await prisma.contact.deleteMany({ where: clients });
      await prisma.client.deleteMany({ where: { id: { in: clientIds } } });
      const jobs = await prisma.job.findMany();
      await prisma.job.deleteMany({
        where: { id: { in: jobs.filter((j) => userIds.includes((j.payload as { userId?: string }).userId ?? "")).map((j) => j.id) } },
      });
      await prisma.activityLog.deleteMany({ where: { actorId: users } });
      await prisma.user.deleteMany({ where: { id: users } });
      await prisma.$disconnect();
    },
  };
}
