import {
  AUTH_SECRET_MIN_LENGTH,
  SECURE_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "./constants";

/**
 * Read the Auth.js JWT secret from the runtime environment. Secrets are never
 * logged or included in responses.
 */
export function getAuthSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.AUTH_SECRET?.trim();
  if (!secret || secret.length < AUTH_SECRET_MIN_LENGTH) {
    throw new Error(
      `AUTH_SECRET is required and must be at least ${AUTH_SECRET_MIN_LENGTH} characters.`,
    );
  }
  return secret;
}

export function sessionCookieName(secure: boolean): string {
  return secure ? SECURE_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
}

/**
 * Secure cookies are always used in production. Local HTTP development uses
 * the non-prefixed Auth.js cookie name.
 */
export function shouldUseSecureCookie(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production";
}

export function getAppBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.APP_BASE_URL || env.NEXTAUTH_URL || "http://localhost:3000").trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("APP_BASE_URL must be a valid absolute URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("APP_BASE_URL must use http or https.");
  }
  return url.origin;
}
