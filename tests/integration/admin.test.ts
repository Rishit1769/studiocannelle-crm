import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getGeneral, saveGeneral, generalSchema } from "@/server/services/workspace/general";
import { actOnMember, createMember, listMembers } from "@/server/services/members";
import { hashPassword } from "@/server/auth/password";
import { STAGE_DEFAULTS } from "@/lib/workspace-general";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;
let adminId: string;
const password = "Integration-Admin-Password-42!";
const actor = () => ({ userId: adminId });
const created: string[] = [];

beforeAll(async () => {
  process.env.APP_BASE_URL ??= "http://localhost:3000";
  process.env.AUTH_SECRET ??= "integration-test-secret-0123456789-abcdefgh";
  fx = workFixtures();
  adminId = (await fx.user({ passwordHash: await hashPassword(password) })).id;
  await fx.prisma.workspaceSetting.deleteMany({ where: { key: "workspace.general" } });
});
afterAll(async () => {
  await fx.prisma.workspaceSetting.deleteMany({ where: { key: "workspace.general" } });
  const members = await fx.prisma.user.findMany({ where: { id: { in: created } }, select: { email: true } });
  await fx.prisma.verificationToken.deleteMany({ where: { identifier: { in: members.map((m: { email: string }) => m.email) } } });
  await fx.prisma.activityLog.deleteMany({ where: { OR: [{ entityId: { in: created } }, { actorId: { in: created } }] } });
  await fx.prisma.user.deleteMany({ where: { id: { in: created } } });
  await fx.cleanup();
});

describe("general settings", () => {
  const value = { studioName: "Test Studio", stageLabels: { ...STAGE_DEFAULTS, WON: "Signed" }, trashRetentionDays: 45 };

  it("defaults, saves with a version and rejects stale or ambiguous edits", async () => {
    expect(await getGeneral(fx.prisma)).toMatchObject({ studioName: "Studio CRM", trashRetentionDays: 30, version: 0 });
    const saved = await saveGeneral(fx.prisma, actor(), generalSchema.parse({ ...value, expectedVersion: 0 }));
    expect(saved).toMatchObject({ studioName: "Test Studio", version: 1 });
    expect(saved.stageLabels.WON).toBe("Signed");
    await expect(saveGeneral(fx.prisma, actor(), { ...value, expectedVersion: 0 })).rejects.toMatchObject({ code: "STALE_VERSION" });
    expect(generalSchema.safeParse({ ...value, expectedVersion: 1, stageLabels: { ...STAGE_DEFAULTS, WON: "lost" } }).success).toBe(false);
    expect(generalSchema.safeParse({ ...value, expectedVersion: 1, trashRetentionDays: 3 }).success).toBe(false);
  });
});

describe("member administration", () => {
  it("requires the administrator's password", async () => {
    await expect(createMember(fx.prisma, actor(), { name: "X", email: "x@example.test", password: "wrong" })).rejects.toMatchObject({
      code: "INVALID_PASSWORD",
    });
  });

  it("invites, deactivates and reactivates a member without exposing secrets", async () => {
    const email = `it-member-${Date.now()}@example.test`;
    const invite = (await createMember(fx.prisma, actor(), { name: "New Member", email, password })) as { link: string };
    expect(invite.link).toMatch(/\/activate\?token=/);
    const member = (await listMembers(fx.prisma)).items.find((m: { email: string }) => m.email === email);
    created.push(member.id);
    expect(Object.keys(member).sort()).toEqual(["email", "id", "name", "state"]);
    await expect(actOnMember(fx.prisma, actor(), member.id, "recovery", password)).rejects.toMatchObject({ code: "MEMBER_ERROR" });
    await actOnMember(fx.prisma, actor(), member.id, "deactivate", password);
    const again = (await actOnMember(fx.prisma, actor(), member.id, "reactivate", password)) as { link: string };
    expect(again.link).toMatch(/\/activate\?token=/);
    expect((await fx.prisma.user.findUniqueOrThrow({ where: { id: member.id } })).state).toBe("PENDING");
  });
});
