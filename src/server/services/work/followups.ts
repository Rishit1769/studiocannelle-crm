import { getCalendarDayBounds } from "@/lib/validation/clients";
import { actorTimeZone, type Actor, type WorkDb } from "./common";

export type FollowUpView = "pending" | "today" | "overdue" | "upcoming";

export async function listFollowUps(
  db: WorkDb,
  actor: Actor,
  filters: { view?: string; ownerId?: string } = {},
  now = new Date(),
) {
  const view: FollowUpView = ["today", "overdue", "upcoming"].includes(filters.view ?? "")
    ? (filters.view as FollowUpView)
    : "pending";
  const timeZone = await actorTimeZone(db, actor.userId);
  const { start: todayStart, end: todayEnd } = getCalendarDayBounds(now, timeZone);
  const base = {
    deletedAt: null,
    stage: { notIn: ["WON", "LOST"] as const },
    ...(filters.ownerId ? { ownerId: filters.ownerId } : {}),
  };
  const dateWhere =
    view === "today"
      ? { gte: todayStart, lt: todayEnd }
      : view === "overdue"
        ? { lt: todayStart }
        : view === "upcoming"
          ? { gte: todayEnd }
          : { not: null };
  const where = { ...base, nextActionAt: dateWhere };
  const [items, total] = await Promise.all([
    db.client.findMany({
      where,
      orderBy: [{ nextActionAt: "asc" }, { id: "asc" }],
      take: 200,
      select: {
        id: true, clientCode: true, brandName: true, stage: true, priority: true,
        nextAction: true, nextActionAt: true, version: true, doNotContact: true,
        owner: { select: { id: true, name: true } },
      },
    }),
    db.client.count({ where }),
  ]);
  return { view, items, total, timeZone };
}
