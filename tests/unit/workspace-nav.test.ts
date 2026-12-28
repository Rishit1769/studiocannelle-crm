import { describe, expect, it } from "vitest";
import { UTILITY_NAV, WORKSPACE_NAV, isNavActive } from "@/components/layout/nav";

describe("workspace navigation", () => {
  it("exposes only implemented destinations", () => {
    expect(WORKSPACE_NAV).toEqual([
      { href: "/", label: "Home" },
      { href: "/clients", label: "Clients" },
      { href: "/pipeline", label: "Pipeline" },
      { href: "/calendar", label: "Calendar" },
      { href: "/tasks", label: "Tasks" },
      { href: "/calls", label: "Call notes" },
      { href: "/proposals", label: "Proposals" },
      { href: "/reports", label: "Reports" },
      { href: "/trash", label: "Trash" },
    ]);
    expect(UTILITY_NAV).toEqual([{ href: "/settings", label: "Settings" }]);
    const hrefs = [...WORKSPACE_NAV, ...UTILITY_NAV].map((item) => item.href);
    for (const unbuilt of ["/projects"]) {
      expect(hrefs).not.toContain(unbuilt);
    }
  });

  it("marks active routes without matching sibling prefixes", () => {
    expect(isNavActive("/", "/")).toBe(true);
    expect(isNavActive("/settings", "/")).toBe(false);
    expect(isNavActive("/clients", "/clients")).toBe(true);
    expect(isNavActive("/clients/new", "/clients")).toBe(true);
    expect(isNavActive("/clients-archive", "/clients")).toBe(false);
    expect(isNavActive("/calls/abc", "/calls")).toBe(true);
    expect(isNavActive(null, "/")).toBe(false);
  });
});
