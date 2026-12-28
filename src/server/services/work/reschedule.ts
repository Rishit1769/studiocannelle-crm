import { updateClient } from "@/server/services/clients";
import { audit, stale, type Actor, type WorkDb } from "./common";
import { updateEvent } from "./events";
import { updateTask } from "./tasks";

/** Calendar drag: writes back to the record the item was derived from. */
export async function reschedule(
  db: WorkDb,
  actor: Actor,
  input: {
    kind: "event" | "task" | "followup" | "project" | "milestone";
    id: string;
    expectedVersion: number;
    startsAt: Date;
    endsAt?: Date | null;
    confirmConflicts?: boolean;
  },
) {
  const { kind, id, expectedVersion, startsAt } = input;
  if (kind === "event") {
    const current = await db.event.findFirst({ where: { id, deletedAt: null } });
    const duration = current ? current.endsAt.getTime() - current.startsAt.getTime() : 3_600_000;
    await updateEvent(db, actor, id, {
      expectedVersion,
      startsAt,
      endsAt: input.endsAt ?? new Date(startsAt.getTime() + duration),
      confirmConflicts: input.confirmConflicts,
    });
  } else if (kind === "task") {
    await updateTask(db, actor, id, { expectedVersion, dueAt: startsAt });
  } else if (kind === "followup") {
    await updateClient(db, actor, id, { expectedVersion, nextActionAt: startsAt });
  } else {
    const model = kind === "project" ? db.project : db.milestone;
    const field = kind === "project" ? "deadline" : "dueAt";
    const result = await model.updateMany({
      // Records in Trash, or belonging to a client in Trash, cannot be moved.
      where:
        kind === "project"
          ? { id, version: expectedVersion, deletedAt: null, client: { deletedAt: null } }
          : { id, version: expectedVersion, project: { deletedAt: null, client: { deletedAt: null } } },
      data: { [field]: startsAt, version: { increment: 1 } },
    });
    if (result.count !== 1) throw stale();
    await audit(db, actor.userId, kind === "project" ? "Project" : "Milestone", id, `${kind}.rescheduled`);
  }
}
