import { describe, expect, it } from "vitest";
import {
  currentLocalInput,
  utcIsoToZonedLocalInput,
  zonedLocalInputToUtcIso,
} from "@/components/calls/format";

describe("call local wall-clock conversion", () => {
  it("converts IST local time to UTC with the +05:30 offset", () => {
    expect(zonedLocalInputToUtcIso("2026-12-27T15:30", "Asia/Kolkata")).toBe(
      "2026-12-27T10:00:00.000Z",
    );
    expect(utcIsoToZonedLocalInput("2026-12-27T10:00:00.000Z", "Asia/Kolkata")).toBe(
      "2026-12-27T15:30",
    );
  });

  it("keeps UTC local wall-clock values identity-mapped", () => {
    expect(zonedLocalInputToUtcIso("2026-12-27T10:00", "UTC")).toBe(
      "2026-12-27T10:00:00.000Z",
    );
    expect(utcIsoToZonedLocalInput("2026-12-27T10:00:00.000Z", "UTC")).toBe(
      "2026-12-27T10:00",
    );
  });

  it("rejects nonexistent DST spring-forward wall-clock times via round-trip", () => {
    // America/New_York skips 02:00-02:59 on 2026-03-08.
    expect(zonedLocalInputToUtcIso("2026-03-08T02:30", "America/New_York")).toBeNull();
    expect(zonedLocalInputToUtcIso("2026-03-08T02:00", "America/New_York")).toBeNull();
    // Immediately before and after the gap are valid.
    expect(zonedLocalInputToUtcIso("2026-03-08T01:59", "America/New_York")).toBe(
      "2026-03-08T06:59:00.000Z",
    );
    expect(zonedLocalInputToUtcIso("2026-03-08T03:00", "America/New_York")).toBe(
      "2026-03-08T07:00:00.000Z",
    );
    // Europe/London skips 01:00-01:59 on 2026-03-29.
    expect(zonedLocalInputToUtcIso("2026-03-29T01:30", "Europe/London")).toBeNull();
    expect(zonedLocalInputToUtcIso("2026-03-29T02:30", "Europe/London")).toBe(
      "2026-03-29T01:30:00.000Z",
    );
  });

  it("resolves ambiguous DST fall-back wall-clock times deterministically to the earlier instant", () => {
    // America/New_York repeats 01:00-01:59 on 2026-11-01 (EDT then EST).
    // Documented behavior: choose the first-occurring, pre-transition offset (EDT, -04:00).
    expect(zonedLocalInputToUtcIso("2026-11-01T01:30", "America/New_York")).toBe(
      "2026-11-01T05:30:00.000Z",
    );
    // Europe/London repeats 01:00-01:59 on 2026-10-25 (BST then GMT).
    expect(zonedLocalInputToUtcIso("2026-10-25T01:30", "Europe/London")).toBe(
      "2026-10-25T00:30:00.000Z",
    );
  });

  it("formats a stable current local value for the chosen time zone", () => {
    const now = new Date("2026-12-27T10:00:00.000Z");
    expect(currentLocalInput("Asia/Kolkata", now)).toBe("2026-12-27T15:30");
    expect(currentLocalInput("UTC", now)).toBe("2026-12-27T10:00");
  });
});
