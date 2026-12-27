import {
  CLIENT_STAGES,
  CLIENT_TABLE_COLUMNS,
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  LOST_REASONS,
  PRIORITIES,
  SERVICE_CATALOG,
  type ClientTableColumn,
  type ServiceKey,
} from "@/lib/validation/clients/constants";
import {
  resolveTimeZone,
  utcIsoToZonedLocalInput,
  zonedLocalInputToUtcIso,
} from "@/components/calls/format";

export { resolveTimeZone, utcIsoToZonedLocalInput, zonedLocalInputToUtcIso };

export const CLIENT_VIEW_OPTIONS = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "today", label: "Follow-ups today" },
  { value: "overdue", label: "Overdue" },
  { value: "hot", label: "Hot leads" },
  { value: "team-input", label: "Needs team input" },
] as const;

export const CLIENT_SORT_VALUES = [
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

export const STAGE_LABELS: Record<string, string> = {
  NEW: "New",
  CONTACTED: "Contacted",
  INTERESTED: "Interested",
  DISCOVERY_SCHEDULED: "Discovery scheduled",
  PROPOSAL_SENT: "Proposal sent",
  NEGOTIATION: "Negotiation",
  WON: "Won",
  LOST: "Lost",
  NURTURE: "Nurture",
};

export const PRIORITY_LABELS: Record<string, string> = {
  HOT: "Hot",
  WARM: "Warm",
  COLD: "Cold",
};

export const LOST_REASON_LABELS: Record<string, string> = {
  BUDGET: "Budget",
  TIMING: "Timing",
  CHOSE_ANOTHER: "Chose another studio",
  NO_RESPONSE: "No response",
  NOT_A_FIT: "Not a fit",
  OTHER: "Other",
};

export const COLUMN_LABELS: Record<ClientTableColumn, string> = {
  clientCode: "Client ID",
  brandName: "Brand name",
  primaryContact: "Primary contact",
  services: "Requirements",
  stage: "Stage",
  priority: "Priority",
  owner: "Owner",
  nextAction: "Next action",
  nextActionAt: "Next action date",
  lastContactedAt: "Last contacted",
  estimatedValue: "Estimated value",
  expectedCloseMonth: "Expected close month",
  doNotContact: "Do not contact",
};

export const ALL_COLUMNS: ClientTableColumn[] = [...CLIENT_TABLE_COLUMNS];

export const DEFAULT_PRIORITY = "WARM";

export const DEFAULT_COLUMN_VISIBILITY: Record<ClientTableColumn, boolean> = {
  clientCode: true,
  brandName: true,
  primaryContact: true,
  services: true,
  stage: true,
  priority: true,
  owner: true,
  nextAction: true,
  nextActionAt: true,
  lastContactedAt: true,
  estimatedValue: false,
  expectedCloseMonth: false,
  doNotContact: true,
};

export function stageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? stage;
}

export function priorityLabel(priority: string): string {
  return PRIORITY_LABELS[priority] ?? priority;
}

export function lostReasonLabel(reason: string): string {
  return LOST_REASON_LABELS[reason] ?? reason;
}

export function isOpenStageValue(stage: string): boolean {
  return stage !== "WON" && stage !== "LOST";
}

export function isValidStage(value: string): boolean {
  return (CLIENT_STAGES as readonly string[]).includes(value);
}

export function isValidPriority(value: string): boolean {
  return (PRIORITIES as readonly string[]).includes(value);
}

export function isValidLostReason(value: string): boolean {
  return (LOST_REASONS as readonly string[]).includes(value);
}

export function isServiceKey(value: string): value is ServiceKey {
  return SERVICE_CATALOG.some((service) => service.key === value);
}

export type ServiceLike = { key: string; name: string; otherDetail?: string | null };

export function serviceLabel(service: ServiceLike): string {
  const name = service.name || service.key;
  if (service.key === "other" && service.otherDetail?.trim()) {
    return `Other: ${service.otherDetail.trim()}`;
  }
  return name;
}

export function servicesSummary(services: ServiceLike[]): string {
  if (services.length === 0) return "—";
  return services.map(serviceLabel).join(", ");
}

export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname.length > 0) {
      return url.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export type SocialLink = { label: string; url: string };

export function normalizeSocialLinks(value: unknown): SocialLink[] {
  const links: SocialLink[] = [];
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as { label?: unknown; url?: unknown };
      const url = typeof record.url === "string" ? safeHttpUrl(record.url.trim()) : null;
      if (!url) continue;
      const label =
        typeof record.label === "string" && record.label.trim() ? record.label.trim() : "Link";
      links.push({ label, url });
    }
  } else if (value && typeof value === "object") {
    for (const [label, rawUrl] of Object.entries(value as Record<string, unknown>)) {
      if (typeof rawUrl !== "string") continue;
      const url = safeHttpUrl(rawUrl.trim());
      if (!url) continue;
      links.push({ label: label.trim() || "Link", url });
    }
  }
  return links.slice(0, 20);
}

export function socialLinksToText(value: unknown): string {
  return normalizeSocialLinks(value)
    .map((link) => `${link.label} | ${link.url}`)
    .join("\n");
}

export function parseSocialLinksText(text: string): { links: SocialLink[]; error: string | null } {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > 20) {
    return { links: [], error: "Provide at most 20 social links." };
  }
  const links: SocialLink[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    let label = "";
    let rawUrl = line;
    const separator = line.indexOf("|");
    if (separator >= 0) {
      label = line.slice(0, separator).trim();
      rawUrl = line.slice(separator + 1).trim();
    }
    const url = safeHttpUrl(rawUrl);
    if (!url) {
      return { links: [], error: `Social link line ${index + 1} must be an http(s) URL.` };
    }
    links.push({ label: label || `Link ${index + 1}`, url });
  }
  return { links, error: null };
}

function zonedDateKey(date: Date, timeZone: string): string {
  const tz = resolveTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "0";
  return `${lookup("year")}-${lookup("month")}-${lookup("day")}`;
}

export type FollowUpStatus = "overdue" | "today" | "upcoming";

export function followUpStatus(
  iso: string | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): FollowUpStatus | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const target = zonedDateKey(date, timeZone);
  const today = zonedDateKey(now, timeZone);
  if (target < today) return "overdue";
  if (target === today) return "today";
  return "upcoming";
}

export function followUpStatusLabel(status: FollowUpStatus): string {
  return status === "overdue" ? "Overdue" : status === "today" ? "Today" : "Upcoming";
}

export function formatDateTime(
  iso: string | null | undefined,
  timeZone: string,
  options: { withYear?: boolean } = {},
): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const tz = resolveTimeZone(timeZone);
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      day: "2-digit",
      month: "short",
      ...(options.withYear === false ? {} : { year: "numeric" }),
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
  } catch {
    return "—";
  }
}

export function formatCurrency(value: string | null | undefined, currency: string): string {
  if (value === null || value === undefined || value.trim() === "") return "—";
  const code = (currency || DEFAULT_CURRENCY).trim().toUpperCase();
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: code,
      minimumFractionDigits: 0,
      maximumFractionDigits: 4,
    }).format(Number(value));
  } catch {
    return `${code} ${value}`;
  }
}

export type StageScheduleInput = {
  stage: string;
  nextAction: string;
  nextActionAtLocal: string;
  lostReason?: string;
  lostReasonDetail?: string;
  timeZone: string;
  now?: Date;
  preserveExistingLostReason?: boolean;
};

export function validateStageSchedule(input: StageScheduleInput): {
  errors: string[];
  nextActionAtIso: string | null;
} {
  const errors: string[] = [];
  const now = input.now ?? new Date();
  const timeZone = resolveTimeZone(input.timeZone || DEFAULT_TIMEZONE);
  const local = input.nextActionAtLocal.trim();
  const iso = local ? zonedLocalInputToUtcIso(local, timeZone) : null;
  if (local && !iso) {
    errors.push("Enter a valid next action date.");
  }

  if (isOpenStageValue(input.stage)) {
    if (!input.nextAction.trim()) {
      errors.push("Next action is required for open clients.");
    }
    if (!local) {
      errors.push("Next action date is required for open clients.");
    }
  }

  if (input.stage === "NURTURE" && iso) {
    if (new Date(iso).getTime() <= now.getTime()) {
      errors.push("Nurture requires a future check-back date.");
    }
  }

  if (input.stage === "LOST") {
    const reason = input.lostReason?.trim() ?? "";
    const detail = input.lostReasonDetail?.trim() ?? "";
    if (!reason && !input.preserveExistingLostReason) {
      errors.push("A lost reason is required when marking a client Lost.");
    }
    if (reason && !isValidLostReason(reason)) {
      errors.push("Select a valid lost reason.");
    }
    if (reason === "OTHER" && !detail) {
      errors.push("Details are required when the lost reason is Other.");
    }
  }

  return { errors, nextActionAtIso: iso };
}

export function formatLocalInputForInstant(
  iso: string | null | undefined,
  timeZone: string,
): string {
  return iso ? utcIsoToZonedLocalInput(iso, resolveTimeZone(timeZone)) : "";
}
