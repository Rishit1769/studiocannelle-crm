import { CLIENT_STAGES, type ClientStageValue } from "@/lib/validation/clients";
import { WorkError, type Actor, type WorkDb } from "./common";

/**
 * Per-person pipeline views. Explicitly mapped accounts see only their own
 * stage list; any other active administrator sees every stage.
 */
export const PIPELINE_STAGE_VIEWS: Record<string, readonly ClientStageValue[]> = {
  "meet.pardeshi@studio.xyz": ["INTERESTED", "ACTIVE", "PROPOSAL_SENT", "NEGOTIATION", "WON", "LOST"],
  "harsheel.chawda@studio.xyz": ["INTERESTED", "ACTIVE", "PROPOSAL_SENT", "NEGOTIATION", "WON", "LOST"],
  "navleen.malhotra@studio.xyz": ["NEW", "CONTACTED", "DISCOVERY_SCHEDULED", "NEGOTIATION", "NURTURE", "WON", "LOST"],
  "rishit.singh@studio.xyz": ["NEW", "CONTACTED", "DISCOVERY_SCHEDULED", "NEGOTIATION", "NURTURE", "WON", "LOST"],
  "raunak.singh@studio.xyz": ["NEW", "CONTACTED", "DISCOVERY_SCHEDULED", "NEGOTIATION", "NURTURE", "WON", "LOST"],
};

export async function getAllowedPipelineStages(
  db: WorkDb,
  actor: Actor,
): Promise<readonly ClientStageValue[]> {
  const user = await db.user.findUnique({
    where: { id: actor.userId },
    select: { email: true, role: true, state: true },
  });
  if (!user || user.state !== "ACTIVE" || user.role !== "ADMIN") {
    throw new WorkError(403, "FORBIDDEN", "Administrator access is required.");
  }
  const mapped = PIPELINE_STAGE_VIEWS[user.email.trim().toLowerCase()];
  return mapped ? [...mapped] : CLIENT_STAGES;
}

export async function assertPipelineStageAllowed(
  db: WorkDb,
  actor: Actor,
  stage: string,
): Promise<void> {
  const allowed = await getAllowedPipelineStages(db, actor);
  if (!allowed.includes(stage as ClientStageValue)) {
    throw new WorkError(403, "PIPELINE_STAGE_FORBIDDEN", "This stage is not in your pipeline view.");
  }
}
