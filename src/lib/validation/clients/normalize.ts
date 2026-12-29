/**
 * Shared normalization helpers for client/contact deduplication and search.
 * Brand names are compared case-insensitively with collapsed whitespace;
 * emails are trimmed/lowercased; phones are compared as digits only.
 */
export function normalizeBrandName(raw: string): string {
  return raw.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizePhone(raw: string): string {
  return raw.replace(/\D/g, "");
}

export function isLikelyEmail(raw: string): boolean {
  const normalized = normalizeEmail(raw);
  if (!normalized || normalized.length > 320) return false;
  if (/\s/.test(normalized)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

export function isLikelyPhone(raw: string): boolean {
  const digits = normalizePhone(raw);
  return /^(?:\+|\(\+)?[\d\s().-]+$/.test(raw.trim()) && digits.length >= 6 && digits.length <= 20;
}

/** Match common Indian mobile dialing forms without rewriting stored phone values. */
export function phoneDuplicateVariants(digits: string): string[] {
  const local = /^(?:0091|91|0)?([6-9]\d{9})$/.exec(digits)?.[1];
  return local ? [local, `91${local}`, `0091${local}`, `0${local}`] : [digits];
}
