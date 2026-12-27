import type { ClientStageValue, LostReasonValue } from "./constants";

export type StageInvariantInput = {
  stage: ClientStageValue;
  nextAction: string | null;
  nextActionAt: Date | null;
  lostReason: LostReasonValue | null;
  lostReasonDetail: string | null;
};

export type StageInvariantIssue = {
  code: string;
  field: string;
  message: string;
};

export function isOpenStage(stage: ClientStageValue): boolean {
  return stage !== "WON" && stage !== "LOST";
}

/**
 * Open leads (including Nurture) require a specific next action and due date.
 * Nurture check-back dates must be in the future. Lost requires a reason and
 * detail for Other. Closed Won/Lost require neither next action nor date.
 */
export function getStageInvariantIssues(
  input: StageInvariantInput,
  now: Date = new Date(),
): StageInvariantIssue[] {
  const issues: StageInvariantIssue[] = [];
  const nextAction = input.nextAction?.trim() ?? "";

  if (isOpenStage(input.stage)) {
    if (!nextAction) {
      issues.push({
        code: "NEXT_ACTION_REQUIRED",
        field: "nextAction",
        message: "A next action is required for open clients.",
      });
    }
    if (!input.nextActionAt) {
      issues.push({
        code: "NEXT_ACTION_DATE_REQUIRED",
        field: "nextActionAt",
        message: "A next action date is required for open clients.",
      });
    }
  }

  if (input.stage === "NURTURE" && input.nextActionAt) {
    if (input.nextActionAt.getTime() <= now.getTime()) {
      issues.push({
        code: "NURTURE_DATE_FUTURE",
        field: "nextActionAt",
        message: "Nurture requires a future check-back date.",
      });
    }
  }

  if (input.stage === "LOST") {
    if (!input.lostReason) {
      issues.push({
        code: "LOST_REASON_REQUIRED",
        field: "lostReason",
        message: "A lost reason is required when a client is marked Lost.",
      });
    } else if (input.lostReason === "OTHER" && !(input.lostReasonDetail?.trim() ?? "")) {
      issues.push({
        code: "LOST_REASON_DETAIL_REQUIRED",
        field: "lostReasonDetail",
        message: "Details are required when the lost reason is Other.",
      });
    }
  } else if (input.lostReason || input.lostReasonDetail?.trim()) {
    issues.push({
      code: "LOST_REASON_NOT_ALLOWED",
      field: "lostReason",
      message: "Lost reason fields are only valid when the stage is Lost.",
    });
  }

  return issues;
}
