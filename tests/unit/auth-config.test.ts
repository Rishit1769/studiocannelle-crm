import { describe, expect, it } from "vitest";
import {
  getAppBaseUrl,
  getAuthSecret,
  sessionCookieName,
  shouldUseSecureCookie,
} from "@/server/auth/config";
import { isSameOriginRequest } from "@/server/auth/origin";

function env(values: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return values as unknown as NodeJS.ProcessEnv;
}

describe("auth runtime config", () => {
  it("requires a strong secret and never returns an empty value", () => {
    expect(() => getAuthSecret(env({}))).toThrow();
    expect(() => getAuthSecret(env({ AUTH_SECRET: "short" }))).toThrow();
    const secret = "0123456789abcdef0123456789abcdef";
    expect(getAuthSecret(env({ AUTH_SECRET: secret }))).toBe(secret);
  });

  it("uses secure __Secure- cookie naming in production only", () => {
    expect(shouldUseSecureCookie(env({ NODE_ENV: "production" }))).toBe(true);
    expect(shouldUseSecureCookie(env({ NODE_ENV: "development" }))).toBe(false);
    expect(sessionCookieName(true)).toBe("__Secure-authjs.session-token");
    expect(sessionCookieName(false)).toBe("authjs.session-token");
  });

  it("derives a validated app base URL", () => {
    expect(getAppBaseUrl(env({ APP_BASE_URL: "https://crm.example.test/path" }))).toBe(
      "https://crm.example.test",
    );
    expect(getAppBaseUrl(env({}))).toBe("http://localhost:3000");
    expect(() => getAppBaseUrl(env({ APP_BASE_URL: "javascript:alert(1)" }))).toThrow();
  });
});

describe("same-origin validation via proxy host headers", () => {
  it("compares Origin against Host/X-Forwarded-Host used by the runtime", () => {
    const request = new Request("http://localhost:3001/api/auth/sign-in", {
      method: "POST",
      headers: {
        origin: "https://crm.example.test",
        host: "localhost:3001",
        "x-forwarded-host": "crm.example.test",
        "x-forwarded-proto": "https",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(isSameOriginRequest(request)).toBe(true);
  });

  it("rejects protocol downgrade/upgrade mismatches", () => {
    const request = new Request("http://localhost:3001/api/auth/sign-in", {
      method: "POST",
      headers: {
        origin: "https://crm.example.test",
        "x-forwarded-host": "crm.example.test",
        "x-forwarded-proto": "http",
      },
    });
    expect(isSameOriginRequest(request)).toBe(false);
  });
});
