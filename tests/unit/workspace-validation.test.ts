import { describe, expect, it } from "vitest";
import {
  DEFAULT_DISCOVERY_CHECKLIST,
  DEFAULT_INTRO_CALL_SCRIPT,
  SNIPPET_MAX_LENGTH,
  WORKSPACE_PLAYBOOK_KEY,
  buildSnippet,
  clientFilterHref,
  defaultWorkspacePlaybook,
  parseWorkspacePlaybook,
  searchQuerySchema,
  updateTimezoneSchema,
  updateWorkspaceSettingsSchema,
} from "@/server/services/workspace";

describe("workspace search query validation", () => {
  it("trims and accepts queries within 2 to 100 characters", () => {
    expect(searchQuerySchema.parse({ q: "  ab  " })).toEqual({ q: "ab" });
    expect(searchQuerySchema.parse({ q: "x".repeat(100) }).q).toHaveLength(100);
  });

  it("rejects empty, too-short and overlong queries", () => {
    expect(() => searchQuerySchema.parse({ q: "" })).toThrow();
    expect(() => searchQuerySchema.parse({ q: " a " })).toThrow();
    expect(() => searchQuerySchema.parse({ q: "x".repeat(101) })).toThrow();
  });
});

describe("buildSnippet", () => {
  it("returns null for empty or non-string input", () => {
    expect(buildSnippet(null, "abc")).toBeNull();
    expect(buildSnippet(undefined, "abc")).toBeNull();
    expect(buildSnippet("   ", "abc")).toBeNull();
    expect(buildSnippet(123 as unknown as string, "abc")).toBeNull();
  });

  it("strips markup and control characters and collapses whitespace", () => {
    const snippet = buildSnippet("Discussed <script>alert(1)</script>\nlaunch\u0000 plan", "launch");
    expect(snippet).toBe("Discussed alert(1) launch plan");
    expect(snippet).not.toContain("<");
    expect(snippet).not.toContain("\u0000");
  });

  it("bounds long text around the match with ellipses", () => {
    const raw = `${"a ".repeat(120)}needle${" b".repeat(120)}`;
    const snippet = buildSnippet(raw, "needle", 80);
    expect(snippet).not.toBeNull();
    expect(snippet!.length).toBeLessThanOrEqual(82);
    expect(snippet).toContain("needle");
    expect(snippet!.startsWith("…")).toBe(true);
    expect(snippet!.endsWith("…")).toBe(true);
    expect(snippet!.length).toBeLessThan(raw.length);
  });

  it("keeps short text unchanged and respects the default cap", () => {
    expect(buildSnippet("Meera Kapoor", "meera")).toBe("Meera Kapoor");
    const longText = "word ".repeat(100);
    const snippet = buildSnippet(longText, "missing");
    expect(snippet).not.toBeNull();
    expect(snippet!.length).toBeLessThanOrEqual(SNIPPET_MAX_LENGTH + 2);
  });
});

describe("timezone schema", () => {
  it("accepts valid IANA identifiers", () => {
    for (const timezone of ["Asia/Kolkata", "UTC", "America/New_York", "Europe/London"]) {
      const parsed = updateTimezoneSchema.parse({ timezone, expectedVersion: 0 });
      expect(parsed.timezone).toBe(timezone);
    }
  });

  it("rejects invalid identifiers and bad versions", () => {
    expect(() => updateTimezoneSchema.parse({ timezone: "Mars/Phobos", expectedVersion: 0 })).toThrow();
    expect(() => updateTimezoneSchema.parse({ timezone: "", expectedVersion: 0 })).toThrow();
    expect(() =>
      updateTimezoneSchema.parse({ timezone: "Asia/Kolkata", expectedVersion: -1 }),
    ).toThrow();
    expect(() =>
      updateTimezoneSchema.parse({ timezone: "Asia/Kolkata", expectedVersion: "0" }),
    ).toThrow();
    expect(() =>
      updateTimezoneSchema.parse({ timezone: "Asia/Kolkata", expectedVersion: 0, extra: true }),
    ).toThrow();
  });
});

describe("workspace playbook schema and parsing", () => {
  it("accepts valid scripts and checklists", () => {
    const parsed = updateWorkspaceSettingsSchema.parse({
      expectedVersion: 1,
      introCallScript: "  Hello  ",
      discoveryChecklist: [" Ask about budget ", "Confirm timeline"],
    });
    expect(parsed.introCallScript).toBe("Hello");
    expect(parsed.discoveryChecklist).toEqual(["Ask about budget", "Confirm timeline"]);
  });

  it("rejects overlong scripts, oversized or empty checklist items and extra keys", () => {
    expect(() =>
      updateWorkspaceSettingsSchema.parse({
        expectedVersion: 0,
        introCallScript: "x".repeat(8001),
        discoveryChecklist: [],
      }),
    ).toThrow();
    expect(() =>
      updateWorkspaceSettingsSchema.parse({
        expectedVersion: 0,
        introCallScript: "",
        discoveryChecklist: Array.from({ length: 31 }, (_, i) => `Item ${i}`),
      }),
    ).toThrow();
    expect(() =>
      updateWorkspaceSettingsSchema.parse({
        expectedVersion: 0,
        introCallScript: "",
        discoveryChecklist: ["   "],
      }),
    ).toThrow();
    expect(() =>
      updateWorkspaceSettingsSchema.parse({
        expectedVersion: 0,
        introCallScript: "",
        discoveryChecklist: ["x".repeat(301)],
      }),
    ).toThrow();
    expect(() =>
      updateWorkspaceSettingsSchema.parse({
        expectedVersion: 0,
        introCallScript: "",
        discoveryChecklist: [],
        unexpected: true,
      }),
    ).toThrow();
  });

  it("falls back to defaults for unreadable stored values", () => {
    const defaults = defaultWorkspacePlaybook();
    expect(defaults.introCallScript).toBe(DEFAULT_INTRO_CALL_SCRIPT);
    expect(defaults.discoveryChecklist).toEqual(DEFAULT_DISCOVERY_CHECKLIST);
    expect(parseWorkspacePlaybook(null)).toEqual(defaults);
    expect(parseWorkspacePlaybook(["bad"])).toEqual(defaults);
    expect(parseWorkspacePlaybook({ introCallScript: 42, discoveryChecklist: "nope" })).toEqual(
      defaults,
    );
    expect(
      parseWorkspacePlaybook({
        introCallScript: "Custom",
        discoveryChecklist: ["  A  ", "", 7, "B"],
      }),
    ).toEqual({ introCallScript: "Custom", discoveryChecklist: ["A", "B"] });
    expect(WORKSPACE_PLAYBOOK_KEY).toBe("workspace.call-playbook");
  });

  it("builds client filter links with encoded parameters", () => {
    expect(clientFilterHref({ view: "today" })).toBe("/clients?view=today");
    expect(clientFilterHref({ view: "all", ownerId: "user 1" })).toBe(
      "/clients?view=all&ownerId=user+1",
    );
    expect(clientFilterHref({ stage: "NEW", ownerId: "abc" })).toBe(
      "/clients?stage=NEW&ownerId=abc",
    );
    expect(clientFilterHref({})).toBe("/clients");
  });
});
