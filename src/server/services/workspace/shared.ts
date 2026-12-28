import { z } from "zod";
import type { AuthDb } from "@/server/auth/session";
import { isValidTimeZone, resolveTimeZone } from "@/lib/validation/clients";

// Runtime (Cloudflare) and Node runner Prisma clients share the schema but
// have nominally different generated types. Workspace services accept both,
// matching the other service boundaries.
export type WorkspaceDb = AuthDb;

export type WorkspaceActor = { userId: string };

export class WorkspaceServiceError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WorkspaceServiceError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const SEARCH_MIN_QUERY = 2;
export const SEARCH_MAX_QUERY = 100;
export const SEARCH_CLIENT_LIMIT = 10;
export const SEARCH_CALL_LIMIT = 10;
export const SEARCH_MAX_RESULTS = SEARCH_CLIENT_LIMIT + SEARCH_CALL_LIMIT;
export const SNIPPET_MAX_LENGTH = 140;

export const searchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(SEARCH_MIN_QUERY, `Search needs at least ${SEARCH_MIN_QUERY} characters.`)
    .max(SEARCH_MAX_QUERY, `Search is limited to ${SEARCH_MAX_QUERY} characters.`),
});

export type SearchQuery = z.infer<typeof searchQuerySchema>;

export const WORKSPACE_PLAYBOOK_KEY = "workspace.call-playbook";
export const INTRO_SCRIPT_MAX_LENGTH = 8000;
export const CHECKLIST_MAX_ITEMS = 30;
export const CHECKLIST_ITEM_MAX_LENGTH = 300;

export const DEFAULT_INTRO_CALL_SCRIPT = [
  "Thanks for taking the time to speak with Studio. Is now still a good moment?",
  "What prompted you to reach out, and what are you hoping to achieve?",
  "Who else is involved in shaping or approving this work?",
  "What timeline are you working towards, and what has been tried before?",
  "If we are a good fit, what would the next step look like for you?",
].join("\n");

export const DEFAULT_DISCOVERY_CHECKLIST = [
  "Confirm the decision-makers and how approvals work.",
  "Understand the core business goal and success measures.",
  "Clarify scope, deliverables and any existing brand assets.",
  "Capture indicative budget range and timeline.",
  "Agree the next action, owner and date before ending the call.",
];

export const discoveryChecklistItemSchema = z
  .string()
  .trim()
  .min(1, "Checklist items cannot be empty.")
  .max(CHECKLIST_ITEM_MAX_LENGTH, `Checklist items are limited to ${CHECKLIST_ITEM_MAX_LENGTH} characters.`);

export const updateWorkspaceSettingsSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    introCallScript: z
      .string()
      .trim()
      .max(INTRO_SCRIPT_MAX_LENGTH, `The script is limited to ${INTRO_SCRIPT_MAX_LENGTH} characters.`),
    discoveryChecklist: z
      .array(discoveryChecklistItemSchema)
      .max(CHECKLIST_MAX_ITEMS, `Keep the checklist to ${CHECKLIST_MAX_ITEMS} items or fewer.`),
  })
  .strict();

export type UpdateWorkspaceSettingsInput = z.infer<typeof updateWorkspaceSettingsSchema>;

export const updateTimezoneSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    timezone: z
      .string()
      .trim()
      .min(1, "Choose a time zone.")
      .max(64, "Time zone is too long.")
      .refine(isValidTimeZone, "Enter a valid IANA time zone identifier."),
  })
  .strict();

export type UpdateTimezoneInput = z.infer<typeof updateTimezoneSchema>;

export type WorkspacePlaybook = {
  introCallScript: string;
  discoveryChecklist: string[];
};

export function defaultWorkspacePlaybook(): WorkspacePlaybook {
  return {
    introCallScript: DEFAULT_INTRO_CALL_SCRIPT,
    discoveryChecklist: [...DEFAULT_DISCOVERY_CHECKLIST],
  };
}

/** Safely reads a stored WorkspaceSetting JSON value, falling back per field. */
export function parseWorkspacePlaybook(value: unknown): WorkspacePlaybook {
  const defaults = defaultWorkspacePlaybook();
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaults;
  const record = value as Record<string, unknown>;
  const script =
    typeof record.introCallScript === "string"
      ? record.introCallScript.slice(0, INTRO_SCRIPT_MAX_LENGTH)
      : defaults.introCallScript;
  let checklist = defaults.discoveryChecklist;
  if (Array.isArray(record.discoveryChecklist)) {
    const items = record.discoveryChecklist
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.length <= CHECKLIST_ITEM_MAX_LENGTH)
      .slice(0, CHECKLIST_MAX_ITEMS);
    checklist = items;
  }
  return { introCallScript: script, discoveryChecklist: checklist };
}

export function normalizePlaybook(input: UpdateWorkspaceSettingsInput): WorkspacePlaybook {
  return {
    introCallScript: input.introCallScript.trim(),
    discoveryChecklist: input.discoveryChecklist
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  };
}

export function canonicalTimeZone(raw: string | null | undefined): string {
  return resolveTimeZone(raw);
}

/**
 * Produces a bounded plain-text snippet around the first match. Control
 * characters and any HTML-like markup are stripped; output is always intended
 * to be rendered as text, never as HTML.
 */
export function buildSnippet(
  raw: string | null | undefined,
  query: string,
  maxLength: number = SNIPPET_MAX_LENGTH,
): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLength) return cleaned;

  const needle = query.trim().toLowerCase();
  const haystack = cleaned.toLowerCase();
  const matchIndex = needle ? haystack.indexOf(needle) : -1;
  const start =
    matchIndex < 0
      ? 0
      : Math.max(0, Math.min(matchIndex - Math.floor(maxLength / 3), cleaned.length - maxLength));
  const window = cleaned.slice(start, start + maxLength).trim();
  const prefix = start > 0 ? "…" : "";
  const suffix = start + maxLength < cleaned.length ? "…" : "";
  return `${prefix}${window}${suffix}`.slice(0, maxLength + 2);
}

export function clientStageLabel(stage: string, labels: Record<string, string> = {}): string {
  if (labels[stage]) return labels[stage];
  switch (stage) {
    case "NEW":
      return "New";
    case "CONTACTED":
      return "Contacted";
    case "INTERESTED":
      return "Interested";
    case "DISCOVERY_SCHEDULED":
      return "Discovery scheduled";
    case "PROPOSAL_SENT":
      return "Proposal sent";
    case "NEGOTIATION":
      return "Negotiation";
    case "WON":
      return "Won";
    case "LOST":
      return "Lost";
    case "NURTURE":
      return "Nurture";
    default:
      return stage;
  }
}

export function callOutcomeLabel(outcome: string): string {
  switch (outcome) {
    case "NO_ANSWER":
      return "No answer";
    case "CALL_BACK":
      return "Call back";
    case "INTERESTED":
      return "Interested";
    case "MEETING_BOOKED":
      return "Meeting booked";
    case "NOT_INTERESTED":
      return "Not interested";
    case "WRONG_NUMBER":
      return "Wrong number";
    default:
      return outcome;
  }
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function clientFilterHref(input: {
  view?: string;
  stage?: string;
  ownerId?: string;
}): string {
  const params = new URLSearchParams();
  if (input.view) params.set("view", input.view);
  if (input.stage) params.set("stage", input.stage);
  if (input.ownerId) params.set("ownerId", input.ownerId);
  const query = params.toString();
  return query ? `/clients?${query}` : "/clients";
}
