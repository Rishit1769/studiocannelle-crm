import type { CallOutcome } from "./types";

export const DEFAULT_CALL_TIMEZONE = "Asia/Kolkata";

export const OUTCOME_OPTIONS: Array<{ value: CallOutcome; label: string }> = [
  { value: "NO_ANSWER", label: "No answer" },
  { value: "CALL_BACK", label: "Call back" },
  { value: "INTERESTED", label: "Interested" },
  { value: "MEETING_BOOKED", label: "Meeting booked" },
  { value: "NOT_INTERESTED", label: "Not interested" },
  { value: "WRONG_NUMBER", label: "Wrong number" },
];

const OUTCOME_LABELS: Record<CallOutcome, string> = {
  NO_ANSWER: "No answer",
  CALL_BACK: "Call back",
  INTERESTED: "Interested",
  MEETING_BOOKED: "Meeting booked",
  NOT_INTERESTED: "Not interested",
  WRONG_NUMBER: "Wrong number",
};

const OUTCOME_STYLES: Record<CallOutcome, string> = {
  NO_ANSWER: "border-muted-foreground/40 bg-muted text-muted-foreground",
  CALL_BACK: "border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  INTERESTED: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  MEETING_BOOKED: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  NOT_INTERESTED: "border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300",
  WRONG_NUMBER: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
};

const STAGE_LABELS: Record<string, string> = {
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

export function outcomeLabel(outcome: CallOutcome | string): string {
  return OUTCOME_LABELS[outcome as CallOutcome] ?? String(outcome);
}

export function outcomeStyle(outcome: CallOutcome | string): string {
  return (
    OUTCOME_STYLES[outcome as CallOutcome] ??
    "border-border bg-muted text-muted-foreground"
  );
}

export function stageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? stage;
}

export function resolveTimeZone(raw: string | null | undefined): string {
  if (raw && typeof raw === "string") {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: raw }).format(new Date());
      return raw;
    } catch {
      return DEFAULT_CALL_TIMEZONE;
    }
  }
  return DEFAULT_CALL_TIMEZONE;
}

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes) =>
    Number.parseInt(parts.find((part) => part.type === type)?.value ?? "0", 10);
  return {
    year: lookup("year"),
    month: lookup("month"),
    day: lookup("day"),
    hour: lookup("hour"),
    minute: lookup("minute"),
    second: lookup("second"),
  };
}

function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const truncated = Math.floor(date.getTime() / 1000) * 1000;
  return asUtc - truncated;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Converts a `datetime-local` wall-clock value interpreted in the viewer's IANA
 * time zone into a UTC ISO instant. Returns null for invalid input and for
 * nonexistent local wall-clock values (the DST spring-forward gap), which are
 * verified by round-tripping the computed instant back to local wall-clock
 * parts. Ambiguous fall-back wall-clock values are deterministic: the earlier
 * (first-occurring, pre-transition offset) instant is selected.
 */
export function zonedLocalInputToUtcIso(localValue: string, timeZone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(localValue.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const hour = Number.parseInt(match[4]!, 10);
  const minute = Number.parseInt(match[5]!, 10);
  const second = match[6] === undefined ? 0 : Number.parseInt(match[6], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const calendar = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return null;
  }
  const tz = resolveTimeZone(timeZone);
  const target = calendar.getTime();
  // Probe offsets around the target so both offsets of a DST fold (and either
  // side of any transition) are considered; a single fixed-point guess can
  // settle on the post-transition offset and miss the earlier fold instant.
  const offsets = new Set<number>();
  for (const hours of [-48, -24, -12, 0, 12, 24, 48]) {
    offsets.add(timeZoneOffsetMs(new Date(target + hours * 60 * 60 * 1000), tz));
  }
  const matches: number[] = [];
  for (const offset of offsets) {
    const candidate = target - offset;
    const roundTrip = getZonedParts(new Date(candidate), tz);
    if (
      roundTrip.year === year &&
      roundTrip.month === month &&
      roundTrip.day === day &&
      roundTrip.hour === hour &&
      roundTrip.minute === minute &&
      roundTrip.second === second
    ) {
      matches.push(candidate);
    }
  }
  if (matches.length === 0) return null;
  return new Date(Math.min(...matches)).toISOString();
}

/**
 * Converts a stored UTC ISO instant to the `datetime-local` value shown in the
 * viewer's IANA time zone.
 */
export function utcIsoToZonedLocalInput(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const tz = resolveTimeZone(timeZone);
  const parts = getZonedParts(date, tz);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

export function currentLocalInput(timeZone: string, now: Date = new Date()): string {
  return utcIsoToZonedLocalInput(now.toISOString(), timeZone);
}

export function formatInTimeZone(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const tz = resolveTimeZone(timeZone);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

export function timeZoneShortLabel(timeZone: string, at: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: resolveTimeZone(timeZone),
      timeZoneName: "short",
    }).formatToParts(at);
    return parts.find((part) => part.type === "timeZoneName")?.value ?? resolveTimeZone(timeZone);
  } catch {
    return resolveTimeZone(timeZone);
  }
}
