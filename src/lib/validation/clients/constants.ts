export const CLIENT_STAGES = [
  "NEW",
  "CONTACTED",
  "ACTIVE",
  "INTERESTED",
  "DISCOVERY_SCHEDULED",
  "PROPOSAL_SENT",
  "NEGOTIATION",
  "WON",
  "LOST",
  "NURTURE",
] as const;
export type ClientStageValue = (typeof CLIENT_STAGES)[number];

export const PRIORITIES = ["HOT", "WARM", "COLD"] as const;
export type PriorityValue = (typeof PRIORITIES)[number];

export const LOST_REASONS = [
  "BUDGET",
  "TIMING",
  "CHOSE_ANOTHER",
  "NO_RESPONSE",
  "NOT_A_FIT",
  "OTHER",
] as const;
export type LostReasonValue = (typeof LOST_REASONS)[number];

export const CLIENT_VIEWS = ["all", "open", "today", "overdue", "upcoming", "pending", "contacted", "uncontacted", "hot", "team-input"] as const;
export type ClientViewValue = (typeof CLIENT_VIEWS)[number];

export const CLIENT_SORTS = [
  "clientCode",
  "brandName",
  "stage",
  "priority",
  "nextActionAt",
  "lastContactedAt",
  "estimatedValue",
  "createdAt",
  "updatedAt",
] as const;
export type ClientSortValue = (typeof CLIENT_SORTS)[number];

export const SERVICE_CATALOG = [
  { key: "brand_identity", name: "Brand Identity", position: 0 },
  { key: "digital_experiences", name: "Digital Experiences", position: 1 },
  { key: "creative_direction", name: "Creative Direction", position: 2 },
  { key: "other", name: "Other", position: 3 },
] as const;

export const SERVICE_KEYS = SERVICE_CATALOG.map((service) => service.key) as [
  "brand_identity",
  "digital_experiences",
  "creative_direction",
  "other",
];
export type ServiceKey = (typeof SERVICE_KEYS)[number];

export const DEFAULT_CURRENCY = "INR";
export const DEFAULT_TIMEZONE = "Asia/Kolkata";
export const DEFAULT_OWNER_EMAIL = "navleen.malhotra@studio.xyz";

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export const CLIENT_TABLE_COLUMNS = [
  "clientCode",
  "brandName",
  "primaryContact",
  "services",
  "stage",
  "priority",
  "owner",
  "nextAction",
  "nextActionAt",
  "lastContactedAt",
  "estimatedValue",
  "expectedCloseMonth",
  "doNotContact",
] as const;
export type ClientTableColumn = (typeof CLIENT_TABLE_COLUMNS)[number];

export const MAX_SAVED_VIEW_NAME_LENGTH = 120;
export const MAX_SAVED_VIEW_COLUMNS = 50;

export const CSV_LIMITS = {
  maxBytes: 512 * 1024,
  maxRows: 500,
} as const;

export const MAX_EXPORT_ROWS = 10_000;
export const MAX_EXPORT_SELECTED_IDS = 500;
