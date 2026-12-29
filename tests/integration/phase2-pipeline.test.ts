import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPipelineColumn } from "@/server/services/work/pipeline";
import { assertPipelineStageAllowed, getAllowedPipelineStages } from "@/server/services/work/pipeline-views";
import { setClientTouch } from "@/server/services/work/touches";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;
beforeAll(() => {
  fx = workFixtures();
});
afterAll(async () => fx.cleanup());

describe("Phase 2 pipeline enhancements", () => {
  it("enforces the named per-user stage views on the server", async () => {
    const meet = await fx.user({ email: "meet.pardeshi@studio.xyz" });
    const navleen = await fx.user({ email: "navleen.malhotra@studio.xyz" });
    const other = await fx.user({ email: `phase2-admin-${Date.now()}@example.test` });
    expect(await getAllowedPipelineStages(fx.prisma, { userId: meet.id })).toEqual([
      "INTERESTED", "ACTIVE", "PROPOSAL_SENT", "NEGOTIATION", "WON", "LOST",
    ]);
    expect(await getAllowedPipelineStages(fx.prisma, { userId: navleen.id })).toEqual([
      "NEW", "CONTACTED", "DISCOVERY_SCHEDULED", "NEGOTIATION", "NURTURE", "WON", "LOST",
    ]);
    expect(await getAllowedPipelineStages(fx.prisma, { userId: other.id })).toContain("ACTIVE");
    await expect(assertPipelineStageAllowed(fx.prisma, { userId: navleen.id }, "INTERESTED")).rejects.toMatchObject({
      code: "PIPELINE_STAGE_FORBIDDEN",
    });
    await expect(assertPipelineStageAllowed(fx.prisma, { userId: meet.id }, "ACTIVE")).resolves.toBeUndefined();
  });

  it("searches, sorts and paginates one pipeline column, and records touch ticks", async () => {
    const owner = await fx.user();
    const actor = { userId: owner.id };
    const client = await fx.client(owner.id, { brandName: "Alpha Search Target", stage: "ACTIVE" });
    await fx.client(owner.id, { brandName: "Beta Other Lead", stage: "ACTIVE" });
    await fx.client(owner.id, { brandName: "Gamma Other Lead", stage: "ACTIVE" });

    const found = await getPipelineColumn(fx.prisma, actor, { stage: "ACTIVE", ownerId: owner.id, q: "Alpha", sort: "az" });
    expect(found.cards.map((card: { id: string }) => card.id)).toEqual([client.id]);
    expect(found.total).toBe(1);

    const page = await getPipelineColumn(fx.prisma, actor, { stage: "ACTIVE", ownerId: owner.id, sort: "az", limit: 2, offset: 0 });
    expect(page.cards).toHaveLength(2);
    expect(page.cards.map((card: { brandName: string }) => card.brandName)).toEqual(["Alpha Search Target", "Beta Other Lead"]);
    expect(page.total).toBe(3);

    const touch = await setClientTouch(fx.prisma, actor, client.id, { kind: "CALL", checked: true });
    expect(touch).toMatchObject({ kind: "CALL", ticked: true, tickedById: owner.id });
    expect(touch.tickedAt).toBeInstanceOf(Date);
    const after = await getPipelineColumn(fx.prisma, actor, { stage: "ACTIVE", ownerId: owner.id, q: "Alpha" });
    expect(after.cards[0].touches).toEqual([
      expect.objectContaining({ kind: "CALL", ticked: true, tickedBy: { id: owner.id, name: owner.name } }),
    ]);
  });
});
