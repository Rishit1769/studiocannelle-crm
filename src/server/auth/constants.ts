/**
 * Approved identity registry and authentication constants.
 *
 * The four listed identities are the only approved initial accounts and all
 * have identical ADMIN privileges. Emails are normalized to trimmed lowercase
 * and access is never inferred from the email domain.
 */
export const ALLOWED_ADMIN_IDENTITIES = [
  { name: "Rishit Singh", email: "rishit.singh@studio.xyz" },
  { name: "Harsheel Chawda", email: "harsheel.chawda@studio.xyz" },
  { name: "Raunak Singh", email: "raunak.singh@studio.xyz" },
  { name: "Navleen Malhotra", email: "navleen.malhotra@studio.xyz" },
] as const;

export type AdminIdentity = { name: string; email: string };

export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const INVITE_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const RECOVERY_TOKEN_TTL_MS = 60 * 60 * 1000;

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const PBKDF2_ITERATIONS = 600_000;

export const SESSION_COOKIE_NAME = "authjs.session-token";
export const SECURE_SESSION_COOKIE_NAME = "__Secure-authjs.session-token";
export const AUTH_SECRET_MIN_LENGTH = 32;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  const normalized = normalizeEmail(email);
  if (!normalized || normalized.length > 320) return false;
  if (/\s/.test(normalized)) return false;
  // Conservative shape check; exact allowlist membership is enforced for
  // bootstrap and account creation remains administrator-only.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

/**
 * Starting password for new accounts. It is public knowledge, so an account
 * using it can do nothing but choose a new password.
 */
