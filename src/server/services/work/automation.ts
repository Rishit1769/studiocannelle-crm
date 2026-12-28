import { ONBOARDING_CHECKLIST } from "@/lib/validation/work";
import { audit, type WorkDb } from "./common";
import { notify } from "./notifications";

const DAY = 86_400_000;

/**
 * Creates the single onboarding project for a won client. `sourceKey` is
 * unique, so retries, re-opening and winning again never create a second one.
 */
export async function ensureOnboardingProject(
  tx: WorkDb,
  actorId: string,
  client: { id: string; brandName: string; ownerId: string },
): Promise<void> {
  const sourceKey = `won:${client.id}`;
  const result = await tx.project.createMany({
    data: [{ clientId: client.id, name: `${client.brandName} onboarding`, ownerId: client.ownerId, sourceKey }],
    skipDuplicates: true,
  });
  if (result.count === 0) return;
  const project = await tx.project.findUnique({ where: { sourceKey }, select: { id: true } });
  const services = await tx.clientService.findMany({ where: { clientId: client.id } });
  if (services.length) {
    await tx.projectService.createMany({
      data: services.map((row: { serviceId: string }) => ({ projectId: project.id, serviceId: row.serviceId })),
    });
  }
  await tx.checklistItem.createMany({
    data: ONBOARDING_CHECKLIST.map((label, position) => ({ projectId: project.id, label, position })),
  });
  await audit(tx, actorId, "Project", project.id, "project.onboarding_created", { clientId: client.id });
}

/** Schedules one follow-up 3 days out, unless something is already planned. */
export async function scheduleProposalFollowUp(
  tx: WorkDb,
  actorId: string,
  client: { id: string; brandName: string; ownerId: string; doNotContact: boolean; nextActionAt: Date | null },
  now: Date = new Date(),
): Promise<void> {
  const clientId = client.id;
  if (client.doNotContact) return;
  // "If not already scheduled": any future follow-up event or next action wins.
  const scheduled =
    (client.nextActionAt && client.nextActionAt > now) ||
    (await tx.event.count({
      where: { clientId, type: "FOLLOW_UP", deletedAt: null, startsAt: { gt: now } },
    })) > 0;
  if (scheduled) return;
  const startsAt = new Date(now.getTime() + 3 * DAY);
  await tx.event.createMany({
    data: [
      {
        clientId,
        type: "FOLLOW_UP",
        title: `Follow up on proposal: ${client.brandName}`.slice(0, 200),
        startsAt,
        endsAt: new Date(startsAt.getTime() + 30 * 60_000),
        sourceKey: `proposal-followup:${clientId}`,
        createdById: actorId,
      },
    ],
    skipDuplicates: true,
  });
  const event = await tx.event.findUnique({ where: { sourceKey: `proposal-followup:${clientId}` } });
  if (event && event.startsAt <= now) {
    // A follow-up from an earlier round has passed: move it rather than add one.
    await tx.event.update({
      where: { id: event.id },
      data: { startsAt, endsAt: new Date(startsAt.getTime() + 30 * 60_000), deletedAt: null, version: { increment: 1 } },
    });
  }
  if (event) {
    await tx.eventAttendee.createMany({
      data: [{ eventId: event.id, userId: client.ownerId }],
      skipDuplicates: true,
    });
  }
}

/**
 * Runs inside the transaction that records a stage change.
 */
export async function onStageChanged(
  tx: WorkDb,
  actorId: string,
  clientId: string,
  toStage: string,
  now: Date = new Date(),
): Promise<void> {
  if (toStage !== "PROPOSAL_SENT" && toStage !== "WON") return;
  const client = await tx.client.findUnique({ where: { id: clientId } });
  if (!client) return;

  if (toStage === "PROPOSAL_SENT") {
    await scheduleProposalFollowUp(tx, actorId, client, now);
    return;
  }

  await ensureOnboardingProject(tx, actorId, client);
  const members = await tx.user.findMany({ where: { state: "ACTIVE" }, select: { id: true } });
  await notify(
    tx,
    {
      recipientIds: members.map((member: { id: string }) => member.id),
      type: "won",
      title: `Deal won: ${client.brandName}`,
      href: `/clients/${client.id}`,
      key: `won:${client.id}`,
    },
    now,
  );
}
