import { z } from "zod";
import { GENERAL_DEFAULTS, STAGE_DEFAULTS, type General, type StageKey } from "@/lib/workspace-general";
import type { AuthDb } from "@/server/auth/session";
import { WorkError } from "@/server/services/work/common";

const KEY = "workspace.general";
const label = z.string().trim().min(1).max(40);
const stages = Object.keys(STAGE_DEFAULTS) as StageKey[];

export const generalSchema = z
  .strictObject({
    expectedVersion: z.number().int().min(0),
    studioName: z.string().trim().min(1).max(60),
    stageLabels: z.strictObject(Object.fromEntries(stages.map((stage) => [stage, label])) as Record<StageKey, typeof label>),
    trashRetentionDays: z.number().int().min(7).max(365),
  })
  .refine((value) => new Set(Object.values(value.stageLabels).map((v) => v.toLowerCase())).size === stages.length, {
    message: "Each stage needs a different name.",
    path: ["stageLabels"],
  });

const stored = z.object({ studioName: z.string(), stageLabels: z.record(z.string(), z.string()), trashRetentionDays: z.number() });

export async function getGeneral(db: AuthDb): Promise<General & { version: number }> {
  const row = await db.workspaceSetting.findUnique({ where: { key: KEY } });
  const parsed = stored.safeParse(row?.value);
  if (!parsed.success) return { ...GENERAL_DEFAULTS, version: 0 };
  return {
    ...parsed.data,
    stageLabels: { ...STAGE_DEFAULTS, ...parsed.data.stageLabels },
    version: Number(row.version),
  };
}

/** Stage keys and their rules are fixed; only the names people see change. */
export async function saveGeneral(db: AuthDb, actor: { userId: string }, input: z.infer<typeof generalSchema>) {
  const { expectedVersion, ...value } = input;
  const stale = () => new WorkError(409, "STALE_VERSION", "These settings changed elsewhere. Reload and try again.");
  await db.$transaction(async (tx: AuthDb) => {
    const row = await tx.workspaceSetting.findUnique({ where: { key: KEY } });
    if (!row) {
      if (expectedVersion !== 0) throw stale();
      await tx.workspaceSetting.create({ data: { key: KEY, value, updatedById: actor.userId, version: 1 } });
    } else {
      const result = await tx.workspaceSetting.updateMany({
        where: { key: KEY, version: expectedVersion },
        data: { value, updatedById: actor.userId, version: { increment: 1 } },
      });
      if (result.count !== 1) throw stale();
    }
    await tx.activityLog.create({
      data: {
        actorId: actor.userId,
        entityType: "WorkspaceSetting",
        entityId: KEY,
        action: "workspace.general_updated",
        metadata: { trashRetentionDays: value.trashRetentionDays },
      },
    });
  });
  return getGeneral(db);
}
