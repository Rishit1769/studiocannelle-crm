import { describe, expect, it } from "vitest";
import { UTILITY_NAV, WORKSPACE_NAV, isNavActive } from "@/components/layout/nav";

describe("workspace navigation", () => {
  it("exposes only implemented destinations", () => {
    expect(WORKSPACE_NAV).toEqual([
      { href: "/", label: "Home" },
      { href: "/clients", label: "Clients" },
      { href: "/pipeline", label: "Pipeline" },
      { href: "/calendar", label: "Calendar" },
      { href: "/follow-ups", label: "Follow-ups" },
      { href: "/tasks", label: "Tasks" },
      { href: "/calls", label: "Call notes" },
      { href: "/notes", label: "General notes" },
      { href: "/proposals", label: "Proposals" },
      { href: "/projects", label: "Projects" },
      { href: "/reports", label: "Reports" },
      { href: "/invoices", label: "Invoices" },
      { href: "/trash", label: "Trash" },
    ]);
    expect(UTILITY_NAV).toEqual([{ href: "/settings", label: "Settings" }]);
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
