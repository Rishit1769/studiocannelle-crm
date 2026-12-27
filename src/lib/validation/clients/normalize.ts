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
  return digits.length >= 6 && digits.length <= 20;
}
