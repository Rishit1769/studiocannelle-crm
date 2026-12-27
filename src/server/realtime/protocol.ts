import { SECURE_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from "../auth/constants";

/**
 * Generic realtime invalidation payload. Events never carry CRM records,
 * identifiers, user data, session tokens or secrets; clients refetch from the
 * authoritative HTTP API after receiving an invalidation.
 */
export type CallInvalidationEvent = {
  type: "invalidate";
  scope: "calls";
};

export const CALL_INVALIDATION_EVENT: Readonly<CallInvalidationEvent> = Object.freeze({
  type: "invalidate",
  scope: "calls",
});

export function buildCallInvalidationEvent(): string {
  return JSON.stringify(CALL_INVALIDATION_EVENT);
}

/**
 * Internal Worker -> Durable Object headers carrying only the minimized
 * credential. Raw JWTs and raw session tokens are never forwarded.
 */
export const REALTIME_SESSION_ID_HEADER = "x-realtime-session-id";
export const REALTIME_USER_ID_HEADER = "x-realtime-user-id";
export const REALTIME_EXPIRES_AT_HEADER = "x-realtime-expires-at";
export const REALTIME_TOKEN_HASH_HEADER = "x-realtime-token-hash";

export function parseCallInvalidationEvent(raw: string): CallInvalidationEvent | null {
  if (typeof raw !== "string" || raw.length > 128) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).length !== 2) return null;
    if (record.type !== "invalidate" || record.scope !== "calls") return null;
    return { type: "invalidate", scope: "calls" };
  } catch {
    return null;
  }
}

export function isRealtimeUpgradeRequest(request: Request): boolean {
  if (request.method !== "GET") return false;
  const upgrade = request.headers.get("upgrade");
  return typeof upgrade === "string" && upgrade.toLowerCase() === "websocket";
}

export type RealtimeSessionCookie = {
  token: string;
  /** Cookie name doubles as the Auth.js JWT salt. */
  salt: string;
};

/**
 * Reads either the production-prefixed or local session cookie name and keeps
 * the original cookie name as the JWT salt. Returns null for missing/empty
 * values; no cookie value is ever logged.
 */
export function readRealtimeSessionCookie(request: Request): RealtimeSessionCookie | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  const values = new Map<string, string>();
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    if (name !== SECURE_SESSION_COOKIE_NAME && name !== SESSION_COOKIE_NAME) continue;
    const rawValue = trimmed.slice(eq + 1);
    if (!rawValue) continue;
    let value = rawValue;
    try {
      value = decodeURIComponent(rawValue);
    } catch {
      value = rawValue;
    }
    if (value) values.set(name, value);
  }
  for (const name of [SECURE_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME]) {
    const token = values.get(name);
    if (token) return { token, salt: name };
  }
  return null;
}
