import { describe, expect, it } from "vitest";
import { normalizeMariaDbUrl } from "@/server/db/url";

describe("normalizeMariaDbUrl", () => {
  it("normalizes Hyperdrive mysql:// URLs to mariadb://", () => {
    expect(
      normalizeMariaDbUrl("mysql://studio:secret@hyperdrive.local:4000/studiocanelle?ssl=true"),
    ).toBe("mariadb://studio:secret@hyperdrive.local:4000/studiocanelle?ssl=true");
  });

  it("keeps mariadb:// URLs unchanged", () => {
    const url = "mariadb://user:pass@127.0.0.1:3306/studiocanelle_test";
    expect(normalizeMariaDbUrl(url)).toBe(url);
  });

  it("trims surrounding whitespace", () => {
    expect(normalizeMariaDbUrl("  mysql://u:p@localhost:3306/db  ")).toBe(
      "mariadb://u:p@localhost:3306/db",
    );
  });

  it("rejects empty, malformed and non-MySQL URLs", () => {
    expect(() => normalizeMariaDbUrl("")).toThrow(/empty/i);
    expect(() => normalizeMariaDbUrl("not a url")).toThrow(/Invalid|Unsupported/i);
    expect(() => normalizeMariaDbUrl("postgresql://u:p@localhost:5432/db")).toThrow(
      /Unsupported database URL scheme/i,
    );
    expect(() => normalizeMariaDbUrl("mysql:///dbname")).toThrow(/missing a host/i);
  });
});
