import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNodePrismaClient, type NodePrismaClient } from "@/server/db/node-client";
import { getTestDatabaseUrl, runTestMigrations } from "./helpers/test-db";
import { deleteDeliveryRows } from "./helpers/delivery-cleanup";

let databaseUrl: string;
let prisma: NodePrismaClient;

beforeAll(() => {
  databaseUrl = getTestDatabaseUrl();
  runTestMigrations(databaseUrl);
  prisma = createNodePrismaClient(databaseUrl);
});

afterAll(async () => {
  if (prisma) {
    // Each test cleans up its own exact, uniquely generated records.
    await prisma.$disconnect();
  }
});

async function createSyntheticUser(prefix: string) {
  const tag = `${prefix}-${randomUUID()}`;
  return prisma.user.create({
    data: {
      email: `it-foundation-${tag}@example.test`,
      name: "Synthetic Test User",
      state: "ACTIVE",
    },
  });
}

async function createSyntheticClient(ownerId: string, brandName = "Synthetic Brand") {
  return prisma.client.create({
    data: {
      clientCode: `T-${randomUUID().slice(0, 12)}`,
      brandName,
      normalizedBrandName: brandName.trim().toLowerCase(),
      ownerId,
      estimatedValue: "12500.5000",
    },
  });
}

describe("MySQL foundation integration", () => {
  it("applies ordered migrations to an isolated MySQL database", async () => {
    const applied = await prisma.$queryRaw<
      Array<{ count: bigint | number }>
    >`SELECT COUNT(*) AS count FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    expect(Number(applied[0]?.count ?? 0)).toBeGreaterThanOrEqual(2);

    const [user, client] = await Promise.all([prisma.user.count(), prisma.client.count()]);
    expect(typeof user).toBe("number");
    expect(typeof client).toBe("number");
  });

  it("commits a multi-record transaction and persists related records", async () => {
    const user = await createSyntheticUser("commit");
    let callLogId: string | undefined;
    let contactId: string | undefined;
    let clientId: string | undefined;
    try {
      const created = await prisma.$transaction(async (tx) => {
        const createdClient = await tx.client.create({
          data: {
            clientCode: `T-${randomUUID().slice(0, 12)}`,
            brandName: "Transactional Brand",
            normalizedBrandName: "transactional brand",
            ownerId: user.id,
            estimatedValue: "49999.9999",
            currency: "INR",
          },
        });
        const contact = await tx.contact.create({
          data: {
            clientId: createdClient.id,
            name: "Synthetic Contact",
            phone: "+91 90000 00000",
            normalizedPhone: "919000000000",
            email: "contact@example.test",
            normalizedEmail: "contact@example.test",
          },
        });
        const callLog = await tx.callLog.create({
          data: {
            clientId: createdClient.id,
            contactId: contact.id,
            authorId: user.id,
            calledAt: new Date("2026-12-27T10:00:00.000Z"),
            outcome: "INTERESTED",
            discussion: "Synthetic discovery call",
          },
        });
        return { client: createdClient, contactId: contact.id, callLogId: callLog.id };
      });
      clientId = created.client.id;
      contactId = created.contactId;
      callLogId = created.callLogId;

      const stored = await prisma.client.findUniqueOrThrow({
        where: { id: created.client.id },
        include: { contacts: true, callLogs: true },
      });
      expect(stored.estimatedValue?.toString()).toBe("49999.9999");
      expect(stored.contacts).toHaveLength(1);
      expect(stored.callLogs).toHaveLength(1);
    } finally {
      if (callLogId) {
        await prisma.callLog.deleteMany({ where: { id: callLogId } });
      }
      if (contactId) {
        await prisma.contact.deleteMany({ where: { id: contactId } });
      }
      if (clientId) {
        await deleteDeliveryRows(prisma, [clientId]);
        await prisma.client.deleteMany({ where: { id: clientId } });
      }
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  });

  it("rolls back the whole transaction when an error is thrown", async () => {
    const rollbackId = randomUUID();
    const email = `it-foundation-rollback-${rollbackId}@example.test`;
    const brandName = `Rolled Back Brand ${rollbackId}`;
    await expect(
      prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email, name: "Rollback User", state: "ACTIVE" },
        });
        await tx.client.create({
          data: {
            clientCode: `T-${rollbackId.slice(0, 12)}`,
            brandName,
            normalizedBrandName: brandName.toLowerCase(),
            ownerId: user.id,
          },
        });
        throw new Error("forced rollback for test");
      }),
    ).rejects.toThrow("forced rollback for test");

    expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
    expect(await prisma.client.findMany({ where: { brandName } })).toHaveLength(0);
  });

  it("binds values safely and preserves quotes/SQL-like text literally", async () => {
    const user = await createSyntheticUser("bind");
    const brandName = `O'Brien '; DROP TABLE \`Client\`; --`;
    let clientId: string | undefined;
    try {
      const client = await createSyntheticClient(user.id, brandName);
      clientId = client.id;
      const stored = await prisma.client.findUniqueOrThrow({ where: { id: client.id } });
      expect(stored.brandName).toBe(brandName);
      // Table still exists and is queryable after the SQL-like payload.
      await expect(prisma.client.count({ where: { id: client.id } })).resolves.toBe(1);
    } finally {
      if (clientId) {
        await deleteDeliveryRows(prisma, [clientId]);
        await prisma.client.deleteMany({ where: { id: clientId } });
      }
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  });

  it("enforces foreign keys for invalid references", async () => {
    const user = await createSyntheticUser("fk");
    try {
      await expect(
        prisma.contact.create({
          data: {
            clientId: `missing-${randomUUID()}`,
            name: "Orphan Contact",
          },
        }),
      ).rejects.toMatchObject({ code: "P2003" });
    } finally {
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  });
});
