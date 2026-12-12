import { describe, expect, it } from "vitest";
import { dayKey, formatSlotLabel, inputValueToIso, isoToLocalInputValue, zonedDateTimeToIso } from "./time";

const KYIV = "Europe/Kyiv";

describe("dayKey", () => {
  it("moves 23:30 UTC to the next day in Kyiv winter time", () => {
    expect(dayKey("2026-01-15T23:30:00.000Z", KYIV)).toBe("2026-01-16");
  });

  it("moves 23:30 UTC to the next day in Kyiv summer time", () => {
    expect(dayKey("2026-07-15T23:30:00.000Z", KYIV)).toBe("2026-07-16");
  });
});

describe("formatSlotLabel", () => {
  it("formats fixed local times in winter and summer", () => {
    expect(formatSlotLabel("2026-01-15T08:00:00.000Z", KYIV)).toBe("10:00");
    expect(formatSlotLabel("2026-07-15T07:00:00.000Z", KYIV)).toBe("10:00");
  });

  it("uses the offset in effect on the Kyiv DST transition day", () => {
    expect(formatSlotLabel("2026-03-29T00:30:00.000Z", KYIV)).toBe("02:30");
    expect(formatSlotLabel("2026-03-29T01:30:00.000Z", KYIV)).toBe("04:30");
  });
});

describe("isoToLocalInputValue", () => {
  it("converts a UTC instant to the wall time in the zone (winter UTC+2, summer UTC+3)", () => {
    expect(isoToLocalInputValue("2026-01-15T08:00:00.000Z", KYIV)).toBe("2026-01-15T10:00");
    expect(isoToLocalInputValue("2026-07-15T07:00:00.000Z", KYIV)).toBe("2026-07-15T10:00");
  });

  it("round-trips with zonedDateTimeToIso without shifting the instant", () => {
    const iso = "2026-07-15T07:45:00.000Z";
    expect(zonedDateTimeToIso(isoToLocalInputValue(iso, KYIV), KYIV)).toBe(iso);
  });
});

describe("inputValueToIso", () => {
  it("preserves the exact instant (incl. seconds) when the input is unchanged", () => {
    const original = "2026-07-15T07:45:30.000Z";
    expect(inputValueToIso(isoToLocalInputValue(original, KYIV), KYIV, original)).toBe(original);
  });

  it("converts a changed input in the zone", () => {
    expect(inputValueToIso("2026-07-15T11:00", KYIV, "2026-07-15T07:45:30.000Z")).toBe("2026-07-15T08:00:00.000Z");
  });

  it("returns null for an empty input", () => {
    expect(inputValueToIso("", KYIV, "2026-07-15T07:45:30.000Z")).toBeNull();
  });
});
