import { describe, expect, it } from "vitest";
import { addDays, computeFreeSlots, zonedWallToUtc } from "../src/crm/core/services/slots.js";
import type { DayRange } from "../src/crm/templates/index.js";

const hours: DayRange[] = [{ start: "09:00", end: "18:00" }];
const starts = (slots: { startsAt: string }[]) => slots.map((slot) => slot.startsAt.slice(11, 16));

describe("zonedWallToUtc", () => {
  it("converts a summer wall time in Europe/Kyiv (EEST, UTC+3)", () => {
    expect(zonedWallToUtc("2026-03-29", "10:00", "Europe/Kyiv").toISOString()).toBe("2026-03-29T07:00:00.000Z");
  });

  it("converts a winter wall time in Europe/Kyiv (EET, UTC+2)", () => {
    expect(zonedWallToUtc("2026-01-15", "10:00", "Europe/Kyiv").toISOString()).toBe("2026-01-15T08:00:00.000Z");
  });
});

describe("addDays", () => {
  it("moves within a month and over month/year boundaries", () => {
    expect(addDays("2026-03-01", 1)).toBe("2026-03-02");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("computeFreeSlots", () => {
  it("fills 09:00-18:00 with 60-minute slots every 15 minutes", () => {
    const slots = computeFreeSlots({
      day: "2026-12-10", workingHours: hours, busy: [], durationMinutes: 60,
    });
    expect(slots).toHaveLength(33);
    expect(starts(slots)[0]).toBe("09:00");
    expect(starts(slots).at(-1)).toBe("17:00");
    expect(slots.at(-1)?.endsAt).toBe("2026-12-10T18:00:00.000Z");
  });

  it("drops every start whose window touches or overlaps a busy interval", () => {
    const slots = computeFreeSlots({
      day: "2026-12-10", workingHours: hours, durationMinutes: 60,
      busy: [{ startsAt: new Date("2026-12-10T10:00:00Z"), endsAt: new Date("2026-12-10T11:00:00Z") }],
    });
    const times = starts(slots);
    expect(times).not.toContain("09:00");
    expect(times).not.toContain("10:00");
    expect(times).not.toContain("11:00");
    expect(times).toContain("11:15");
    for (const slot of slots) {
      const start = new Date(slot.startsAt).getTime();
      const end = new Date(slot.endsAt).getTime();
      expect(end <= new Date("2026-12-10T10:00:00Z").getTime() || start >= new Date("2026-12-10T11:00:00Z").getTime()).toBe(true);
    }
  });

  it("stops 120-minute slots at 16:00", () => {
    const slots = computeFreeSlots({
      day: "2026-12-10", workingHours: hours, busy: [], durationMinutes: 120,
    });
    expect(starts(slots).at(-1)).toBe("16:00");
  });

  it("keeps wall-clock slots correct across the Kyiv DST jump", () => {
    const slots = computeFreeSlots({
      day: "2026-03-29", workingHours: hours, busy: [], durationMinutes: 60,
      timeZone: "Europe/Kyiv",
    });
    expect(slots[0]?.startsAt).toBe("2026-03-29T06:00:00.000Z");
    expect(slots.at(-1)?.startsAt).toBe("2026-03-29T14:00:00.000Z");
  });
});
