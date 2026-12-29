import type { PrismaClient } from "@/generated/prisma/client";
import { NextResponse } from "next/server";
import { getPrismaClient } from "@/server/db";
import { getAuthSecret, sessionCookieName, shouldUseSecureCookie } from "./config";
import { SESSION_TTL_MS } from "./constants";
import { isSameOriginRequest } from "./origin";
import { verifySession, type AuthSession } from "./session";

export function jsonNoStore(body: unknown, init?: { status?: number }): NextResponse {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: {
      "Cache-Control": "no-store, max-age=0",
      Pragma: "no-cache",
    },
  });
}

/**
 * State-changing auth endpoints require same-origin JSON requests. Combined
 * with SameSite cookies this blocks cross-site request forgery.
 */
export function rejectUnsafeMutation(request: Request): NextResponse | null {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("application/json")) {
    return jsonNoStore({ error: "Unsupported request." }, { status: 415 });
  }
  if (!isSameOriginRequest(request)) {
    return jsonNoStore({ error: "Request origin not allowed." }, { status: 403 });
  }
  return null;
}

export function getClientIp(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return "unknown";
}

export function readSessionCookie(request: Request): string | null {
  const secure = shouldUseSecureCookie();
  const name = sessionCookieName(secure);
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName !== name) continue;
    const value = rest.join("=");
    if (!value) return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export function setSessionCookie(
  response: NextResponse,
  token: string,
  maxAgeSeconds: number = Math.floor(SESSION_TTL_MS / 1000),
): void {
  const secure = shouldUseSecureCookie();
  response.cookies.set({
    name: sessionCookieName(secure),
    value: token,
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  const secure = shouldUseSecureCookie();
  response.cookies.set({
    name: sessionCookieName(secure),
    value: "",
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
    expires: new Date(0),
  });
}

export async function getSessionFromRequest(
  request: Request,
  db?: PrismaClient,
  options: { allowPasswordChange?: boolean } = {},
): Promise<AuthSession | null> {
  const token = readSessionCookie(request);
  if (!token) return null;
  // An invalid session resolves to null. Infrastructure failures must reach
  // the route's server-error handler so a recoverable outage is not reported
  // as an expired login. Access remains denied until verification succeeds.
  const prisma = db ?? (await getPrismaClient());
  const secret = getAuthSecret();
  const salt = sessionCookieName(shouldUseSecureCookie());
  return verifySession(prisma, { token, secret, salt, ...options });
}
