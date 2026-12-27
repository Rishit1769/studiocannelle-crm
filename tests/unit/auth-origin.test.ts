import { describe, expect, it } from "vitest";
import { isSameOriginRequest } from "@/server/auth/origin";

function makeRequest(url: string, headers: Record<string, string> = {}) {
  return new Request(url, { method: "POST", headers });
}

describe("same-origin validation for state-changing auth requests", () => {
  it("accepts matching Origin and same-origin fetch metadata", () => {
    expect(
      isSameOriginRequest(
        makeRequest("https://crm.example.test/api/auth/sign-in", {
          origin: "https://crm.example.test",
          "sec-fetch-site": "same-origin",
        }),
      ),
    ).toBe(true);
    expect(
      isSameOriginRequest(
        makeRequest("https://crm.example.test/api/auth/sign-in", {
          origin: "https://crm.example.test",
          "sec-fetch-site": "none",
        }),
      ),
    ).toBe(true);
  });

  it("rejects missing, mismatched or cross-site requests", () => {
    expect(isSameOriginRequest(makeRequest("https://crm.example.test/api/auth/sign-in"))).toBe(false);
    expect(
      isSameOriginRequest(
        makeRequest("https://crm.example.test/api/auth/sign-in", {
          origin: "https://evil.example.test",
        }),
      ),
    ).toBe(false);
    expect(
      isSameOriginRequest(
        makeRequest("https://crm.example.test/api/auth/sign-in", {
          origin: "https://crm.example.test",
          "sec-fetch-site": "cross-site",
        }),
      ),
    ).toBe(false);
    expect(
      isSameOriginRequest(
        makeRequest("https://crm.example.test/api/auth/sign-in", {
          origin: "https://crm.example.test",
          "sec-fetch-site": "same-site",
        }),
      ),
    ).toBe(false);
  });
});
