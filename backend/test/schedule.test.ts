import { describe, expect, it } from "vitest";
import { getWorkingIntervals, normalizeConfig } from "../src/crm/core/services/schedule.js";
import { templateConfig } from "../src/crm/templates/index.js";
import type { BusinessConfig, Weekday } from "../src/crm/core/settings/business-config.js";

function config(): BusinessConfig {
  return templateConfig("beauty_salon", "Europe/Kyiv");
}

describe("getWorkingIntervals", () => {
  it("returns the Saturday override for a Saturday", () => {
    const cfg = config();
    cfg.schedule.dayOverrides = { sat: { openTime: "10:00", closeTime: "15:00" } };
    expect(getWorkingIntervals(cfg, "2026-12-19")).toEqual([
      { start: "10:00", end: "15:00" },
    ]);
  });

  it("returns nothing on a day off", () => {
    const cfg = config();
    cfg.schedule.daysOff = ["sun"];
    expect(getWorkingIntervals(cfg, "2026-12-20")).toEqual([]);
  });

  it("returns nothing on a closed date and keeps neighbouring days open", () => {
    const cfg = config();
    cfg.schedule.closedDates = [{ date: "2026-01-01" }, { date: "2026-01-08" }];
    expect(getWorkingIntervals(cfg, "2026-01-01")).toEqual([]);
    expect(getWorkingIntervals(cfg, "2026-01-08")).toEqual([]);
    // Not a range anymore: the day between two closed dates stays open (2026-01-02 = Fri).
    expect(getWorkingIntervals(cfg, "2026-01-02")).toEqual([{ start: "09:00", end: "18:00" }]);
    // Days just outside the closed dates keep their normal hours (2025-12-31 = Wed, 2026-01-09 = Fri).
    expect(getWorkingIntervals(cfg, "2025-12-31")).toEqual([{ start: "09:00", end: "18:00" }]);
    expect(getWorkingIntervals(cfg, "2026-01-09")).toEqual([{ start: "09:00", end: "18:00" }]);
  });

  it("subtracts the break from the working window", () => {
    const cfg = config();
    cfg.schedule.hours = { openTime: "09:00", closeTime: "18:00", breakStart: "13:00", breakEnd: "14:00" };
    expect(getWorkingIntervals(cfg, "2026-12-18")).toEqual([
      { start: "09:00", end: "13:00" },
      { start: "14:00", end: "18:00" },
    ]);
  });
});

describe("normalizeConfig", () => {
  const legacy = {
    timezone: "Europe/Kyiv",
    statuses: config().statuses,
    workingHours: {
      mon: [{ start: "09:00", end: "18:00" }],
      tue: [{ start: "09:00", end: "18:00" }],
      wed: [{ start: "09:00", end: "18:00" }],
      thu: [{ start: "09:00", end: "18:00" }],
      fri: [{ start: "09:00", end: "18:00" }],
      sat: [{ start: "10:00", end: "15:00" }],
      sun: [],
    },
  };

  it("derives daysOff, shared hours and per-day overrides from legacy workingHours", () => {
    const normalized = normalizeConfig(legacy);
    expect(normalized.schedule).toEqual({
      daysOff: ["sun"],
      hours: { openTime: "09:00", closeTime: "18:00" },
      dayOverrides: { sat: { openTime: "10:00", closeTime: "15:00" } },
      closedDates: [],
    });
    expect(normalized.timezone).toBe("Europe/Kyiv");
    expect("workingHours" in normalized).toBe(false);
  });

  it("expands legacy closed-date ranges into individual dates", () => {
    const cfg = config();
    const withLegacy = {
      ...cfg,
      schedule: {
        ...cfg.schedule,
        closedDates: [{ dateFrom: "2026-01-01", dateTo: "2026-01-03", note: "New Year" }],
      },
    };
    const normalized = normalizeConfig(withLegacy as unknown as Record<string, unknown>);
    expect(normalized.schedule.closedDates).toEqual([
      { date: "2026-01-01", note: "New Year" },
      { date: "2026-01-02", note: "New Year" },
      { date: "2026-01-03", note: "New Year" },
    ]);
  });

  it("leaves already-individual closed dates untouched", () => {
    const cfg = config();
    cfg.schedule.closedDates = [{ date: "2026-12-31", note: "NYE" }];
    const normalized = normalizeConfig(cfg as unknown as Record<string, unknown>);
    expect(normalized.schedule.closedDates).toEqual([{ date: "2026-12-31", note: "NYE" }]);
  });

  it("keeps only the first range when a legacy day has several", () => {
    const normalized = normalizeConfig({
      ...legacy,
      workingHours: {
        ...legacy.workingHours,
        mon: [{ start: "09:00", end: "13:00" }, { start: "14:00", end: "18:00" }],
        tue: [{ start: "09:00", end: "13:00" }],
        wed: [{ start: "09:00", end: "13:00" }],
        thu: [{ start: "09:00", end: "13:00" }],
        fri: [{ start: "09:00", end: "13:00" }],
      },
    });
    expect(normalized.schedule.hours).toEqual({ openTime: "09:00", closeTime: "13:00" });
    expect(normalized.schedule.dayOverrides).toEqual({
      sat: { openTime: "10:00", closeTime: "15:00" },
    });
    expect(normalized.schedule.daysOff).toEqual(["sun"]);
  });

  it("returns a config that already has a schedule untouched", () => {
    const cfg = config();
    expect(normalizeConfig(cfg)).toBe(cfg);
  });

  it("fails closed when neither schedule nor workingHours is present", () => {
    const normalized = normalizeConfig({ timezone: "UTC", statuses: config().statuses });
    expect(normalized.schedule.daysOff).toEqual<Weekday[]>(
      ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
    );
    expect(getWorkingIntervals(normalized, "2026-12-18")).toEqual([]);
  });

  it("preserves makes and future keys", () => {
    const normalized = normalizeConfig({
      ...config(), makes: ["Toyota"], customKey: "x",
    } as unknown as Record<string, unknown>);
    expect((normalized as Record<string, unknown>).makes).toEqual(["Toyota"]);
    expect((normalized as Record<string, unknown>).customKey).toBe("x");
  });
});
