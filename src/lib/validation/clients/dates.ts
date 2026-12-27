import { DEFAULT_TIMEZONE } from "./constants";

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function resolveTimeZone(raw: string | null | undefined): string {
  const candidate = raw?.trim();
  if (candidate && isValidTimeZone(candidate)) return candidate;
  return DEFAULT_TIMEZONE;
}

function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const value = parts.find((part) => part.type === type)?.value ?? "0";
    return Number.parseInt(value, 10);
  };
  return {
    year: lookup("year"),
    month: lookup("month"),
    day: lookup("day"),
    hour: lookup("hour"),
    minute: lookup("minute"),
    second: lookup("second"),
  };
}

/**
 * Offset in milliseconds between the given instant's wall-clock in `timeZone`
 * and UTC (positive east of UTC, e.g. +05:30 for Asia/Kolkata).
 */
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

/** UTC instant for local midnight (00:00:00) of the given calendar date. */
export function localMidnightUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): Date {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const target = Date.UTC(year, month - 1, day, 0, 0, 0);
  let guess = target;
  for (let i = 0; i < 4; i += 1) {
    const offset = timeZoneOffsetMs(new Date(guess), tz);
    const next = target - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/**
 * Returns [start, end) UTC instants for the actor's local calendar day that
 * contains `now`. Used for today/overdue views without fetching all rows.
 */
export function getCalendarDayBounds(
  now: Date,
  timeZone: string,
): { start: Date; end: Date } {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const local = getZonedParts(now, tz);
  const start = localMidnightUtc(local.year, local.month, local.day, tz);
  const nextCalendar = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
  const end = localMidnightUtc(
    nextCalendar.getUTCFullYear(),
    nextCalendar.getUTCMonth() + 1,
    nextCalendar.getUTCDate(),
    tz,
  );
  return { start, end };
}
