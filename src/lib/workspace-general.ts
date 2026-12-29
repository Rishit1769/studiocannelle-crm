// Workspace-wide naming and retention. One studio uses this deployment, so a
// module value set by the layout is shared safely by every render.
export const STAGE_DEFAULTS = {
  NEW: "New",
  CONTACTED: "Contacted",
  ACTIVE: "Active",
  INTERESTED: "Interested",
  DISCOVERY_SCHEDULED: "Discovery scheduled",
  PROPOSAL_SENT: "Proposal sent",
  NEGOTIATION: "Negotiation",
  WON: "Won",
  LOST: "Lost",
  NURTURE: "Nurture",
} as const;
export type StageKey = keyof typeof STAGE_DEFAULTS;

export type General = { studioName: string; stageLabels: Record<string, string>; trashRetentionDays: number };

export const GENERAL_DEFAULTS: General = { studioName: "Studio CRM", stageLabels: { ...STAGE_DEFAULTS }, trashRetentionDays: 30 };

let current = GENERAL_DEFAULTS;
export const setGeneral = (value: General) => {
  current = value;
};
export const studioName = () => current.studioName;
export const retentionDays = () => current.trashRetentionDays;
export const stageName = (stage: string) => current.stageLabels[stage] ?? stage;
