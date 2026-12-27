import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

type HeaderRule = { source: string; headers: Array<{ key: string; value: string }> };

function headerValue(rules: HeaderRule[], source: string, key: string): string | undefined {
  const rule = rules.find((entry) => entry.source === source);
  return rule?.headers.find((header) => header.key.toLowerCase() === key.toLowerCase())?.value;
}

describe("response security configuration", () => {
  it("applies nosniff, frame denial, referrer and permissions policies globally", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(typeof nextConfig.headers).toBe("function");
    const rules = (await nextConfig.headers!()) as unknown as HeaderRule[];

    expect(headerValue(rules, "/:path*", "X-Content-Type-Options")).toBe("nosniff");
    expect(headerValue(rules, "/:path*", "X-Frame-Options")).toBe("DENY");
    expect(headerValue(rules, "/:path*", "Content-Security-Policy")).toBe(
      "frame-ancestors 'none'",
    );
    expect(headerValue(rules, "/:path*", "Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    const permissions = headerValue(rules, "/:path*", "Permissions-Policy") ?? "";
    expect(permissions).toContain("camera=()");
    expect(permissions).toContain("microphone=()");
    expect(permissions).toContain("geolocation=()");
  });

  it("keeps token pages no-store and no-referrer after the global rules", async () => {
    const rules = (await nextConfig.headers!()) as unknown as HeaderRule[];
    const globalIndex = rules.findIndex((entry) => entry.source === "/:path*");
    for (const source of ["/activate", "/activate/:path*", "/recover", "/recover/:path*"]) {
      const index = rules.findIndex((entry) => entry.source === source);
      expect(index).toBeGreaterThan(globalIndex);
      expect(headerValue(rules, source, "Cache-Control")).toContain("no-store");
      expect(headerValue(rules, source, "Pragma")).toContain("no-cache");
      expect(headerValue(rules, source, "Referrer-Policy")).toBe("no-referrer");
    }
  });
});
