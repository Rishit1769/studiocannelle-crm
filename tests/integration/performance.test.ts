import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listClientsQuerySchema } from "@/lib/validation/clients";
import { listClients } from "@/server/services/clients";
import { getPipeline } from "@/server/services/work/pipeline";
import { getReport } from "@/server/services/work/reports";
import { getHomeOverview } from "@/server/services/workspace";
import { workFixtures } from "./helpers/work-fixtures";

const LEADS = 5000;
const tag = `perf-${randomUUID().slice(0, 8)}`;
let fx: ReturnType<typeof workFixtures>;
let userId: string;

beforeAll(async () => {
  fx = workFixtures();
  userId = (await fx.user()).id;
  const stages = ["NEW", "CONTACTED", "INTERESTED", "PROPOSAL_SENT", "NEGOTIATION"] as const;
  await fx.prisma.client.createMany({
    data: Array.from({ length: LEADS }, (_, i) => ({
      clientCode: `P${tag.slice(5, 11)}-${i}`,
      brandName: `${tag} ${i}`,
      normalizedBrandName: `${tag} ${i}`,
      ownerId: userId,
      createdById: userId,
      updatedById: userId,
      stage: stages[i % stages.length]!,
      nextAction: "Call",
      nextActionAt: new Date(Date.now() + ((i % 30) - 10) * 86_400_000),
      estimatedValue: "1000",
    })),
  });
}, 60_000);

afterAll(async () => {
  await fx.prisma.client.deleteMany({ where: { createdById: userId } });
  await fx.cleanup();
});

describe(`with ${LEADS} leads`, () => {
  const actor = () => ({ userId });
  it.each([
    ["home dashboard", () => getHomeOverview(fx.prisma, actor())],
    ["client list", () => listClients(fx.prisma, actor(), listClientsQuerySchema.parse({}))],
    ["pipeline", () => getPipeline(fx.prisma, actor(), {})],
    ["reports", () => getReport(fx.prisma, actor(), {})],
  ])("%s answers in under 2 seconds", async (name, run) => {
    const start = performance.now();
    await run();
    const elapsed = Math.round(performance.now() - start);
    console.log(`${name}: ${elapsed} ms`);
    expect(elapsed).toBeLessThan(2000);
  });
});
