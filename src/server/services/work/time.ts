import type { z } from "zod";
import type { timeEntrySchema } from "@/lib/validation/extras";
import { assertActiveMembers, audit, notFound, type Actor, type WorkDb } from "./common";

const visibleProject = { deletedAt: null, client: { deletedAt: null } };

async function requireProject(db: WorkDb, projectId: string) {
  if (!(await db.project.findFirst({ where: { id: projectId, ...visibleProject } }))) throw notFound("Project");
}

export async function listTime(db: WorkDb, projectId: string) {
  await requireProject(db, projectId);
  const where = { projectId, deletedAt: null };
  const [items, grouped] = await Promise.all([
    db.timeEntry.findMany({
      where,
      include: { user: { select: { id: true, name: true } } },
      orderBy: [{ workDate: "desc" }, { createdAt: "desc" }],
      take: 200,
    }),
    // Totals cover every entry, not only the page shown.
    db.timeEntry.groupBy({ by: ["userId"], where, _sum: { minutes: true } }),
  ]);
  const users = await db.user.findMany({
    where: { id: { in: grouped.map((g: { userId: string }) => g.userId) } },
    select: { id: true, name: true },
  });
  const names = new Map<string, string>(users.map((u: { id: string; name: string }) => [u.id, u.name]));
  const byMember = grouped.map((g: { userId: string; _sum: { minutes: number | null } }) => ({
    name: names.get(g.userId) ?? "Former member",
    minutes: g._sum.minutes ?? 0,
  }));
  return { items, byMember, totalMinutes: byMember.reduce((sum: number, m: { minutes: number }) => sum + m.minutes, 0) };
}

export async function logTime(db: WorkDb, actor: Actor, projectId: string, input: z.infer<typeof timeEntrySchema>) {
  await requireProject(db, projectId);
  const userId = input.userId ?? actor.userId;
  await assertActiveMembers(db, [userId]);
  const entry = await db.timeEntry.create({
    data: { projectId, userId, workDate: input.workDate, minutes: input.minutes, note: input.note },
  });
  await audit(db, actor.userId, "TimeEntry", entry.id, "time.logged", { projectId, minutes: input.minutes });
  return entry;
}

export async function removeTime(db: WorkDb, actor: Actor, id: string) {
  const result = await db.timeEntry.updateMany({
    where: { id, deletedAt: null, project: visibleProject },
    data: { deletedAt: new Date() },
  });
  if (result.count !== 1) throw notFound("Time entry");
  await audit(db, actor.userId, "TimeEntry", id, "time.removed");
}
