import { describe, expect, it } from "vitest";
import {
  followUpStatus,
  followUpStatusLabel,
  formatCurrency,
  normalizeSocialLinks,
  parseSocialLinksText,
  safeHttpUrl,
  socialLinksToText,
  validateStageSchedule,
} from "@/components/clients/format";

describe("client follow-up status in actor timezone", () => {
  const now = new Date("2026-12-27T10:00:00.000Z"); // 15:30 IST on 27 Dec

  it("labels overdue, today and upcoming using IST calendar days", () => {
    expect(followUpStatus("2026-12-26T17:00:00.000Z", "Asia/Kolkata", now)).toBe("overdue");
    expect(followUpStatus("2026-12-27T05:00:00.000Z", "Asia/Kolkata", now)).toBe("today");
    expect(followUpStatus("2026-12-27T20:00:00.000Z", "Asia/Kolkata", now)).toBe("upcoming");
    expect(followUpStatusLabel("overdue")).toBe("Overdue");
    expect(followUpStatusLabel("today")).toBe("Today");
    expect(followUpStatusLabel("upcoming")).toBe("Upcoming");
  });

  it("uses the timezone boundary rather than UTC date", () => {
    // 2026-12-27T20:00Z is already 28 Dec in IST, so it is upcoming relative to 27 Dec IST.
    expect(followUpStatus("2026-12-27T20:00:00.000Z", "Asia/Kolkata", now)).toBe("upcoming");
    // In UTC the same instant is still 27 Dec (today).
    expect(followUpStatus("2026-12-27T20:00:00.000Z", "UTC", now)).toBe("today");
    // Invalid or missing dates yield no status.
    expect(followUpStatus(null, "Asia/Kolkata", now)).toBeNull();
    expect(followUpStatus("not-a-date", "Asia/Kolkata", now)).toBeNull();
  });
});

describe("safe links and social links", () => {
  it("allows only http(s) URLs", () => {
    expect(safeHttpUrl("https://example.com/studio")).toBe("https://example.com/studio");
    expect(safeHttpUrl("http://example.com")).toBe("http://example.com/");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,hi")).toBeNull();
    expect(safeHttpUrl("https://exa mple.com")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });

  it("normalizes stored array and record shapes", () => {
    expect(
      normalizeSocialLinks([
        { label: "Instagram", url: "https://instagram.com/studio" },
        { label: "Bad", url: "javascript:alert(1)" },
      ]),
    ).toEqual([{ label: "Instagram", url: "https://instagram.com/studio" }]);
    expect(normalizeSocialLinks({ LinkedIn: "https://linkedin.com/company/studio" })).toEqual([
      { label: "LinkedIn", url: "https://linkedin.com/company/studio" },
    ]);
    expect(
      socialLinksToText([{ label: "Site", url: "https://example.com/" }]),
    ).toBe("Site | https://example.com/");
  });

  it("parses editable text lines and rejects invalid URLs", () => {
    const parsed = parseSocialLinksText(
      "Instagram | https://instagram.com/studio\nhttps://example.com",
    );
    expect(parsed.error).toBeNull();
    expect(parsed.links).toEqual([
      { label: "Instagram", url: "https://instagram.com/studio" },
      { label: "Link 2", url: "https://example.com/" },
    ]);
    const invalid = parseSocialLinksText("Bad | ftp://example.com");
    expect(invalid.links).toEqual([]);
    expect(invalid.error).toMatch(/line 1/i);
  });
});

describe("stage schedule and invariant validation", () => {
  const timeZone = "Asia/Kolkata";

  it("requires action and date for open stages and converts local input to UTC", () => {
    const missing = validateStageSchedule({
      stage: "NEW",
      nextAction: "",
      nextActionAtLocal: "",
      timeZone,
    });
    expect(missing.errors).toContain("Next action is required for open clients.");
    expect(missing.errors).toContain("Next action date is required for open clients.");

    const valid = validateStageSchedule({
      stage: "NEW",
      nextAction: "Send proposal",
      nextActionAtLocal: "2026-12-30T15:30",
      timeZone,
      now: new Date("2026-12-27T10:00:00.000Z"),
    });
    expect(valid.errors).toEqual([]);
    expect(valid.nextActionAtIso).toBe("2026-12-30T10:00:00.000Z");
  });

  it("guards Nurture future dates and Lost reason rules", () => {
    const now = new Date("2026-12-27T10:00:00.000Z");
    const pastNurture = validateStageSchedule({
      stage: "NURTURE",
      nextAction: "Check back next month",
      nextActionAtLocal: "2026-12-26T15:30",
      timeZone,
      now,
    });
    expect(pastNurture.errors).toContain("Nurture requires a future check-back date.");

    const lostMissing = validateStageSchedule({
      stage: "LOST",
      nextAction: "",
      nextActionAtLocal: "",
      timeZone,
      now,
    });
    expect(lostMissing.errors).toContain(
      "A lost reason is required when marking a client Lost.",
    );

    const lostOther = validateStageSchedule({
      stage: "LOST",
      nextAction: "",
      nextActionAtLocal: "",
      lostReason: "OTHER",
      lostReasonDetail: "",
      timeZone,
      now,
    });
    expect(lostOther.errors).toContain(
      "Details are required when the lost reason is Other.",
    );
  });

  it("formats currency safely", () => {
    expect(formatCurrency(null, "INR")).toBe("—");
    expect(formatCurrency("125000", "INR")).toContain("1,25,000");
    expect(formatCurrency("100", "ZZZ").replace(/\s+/g, " ")).toBe("ZZZ 100");
  });
});
