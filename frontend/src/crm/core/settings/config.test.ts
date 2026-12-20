import { describe, expect, it } from "vitest";
import { validateConfig } from "./config";
import type { BusinessConfig, StatusKind, Weekday } from "./types";

function validConfig(): BusinessConfig {
  return {
    timezone: "Europe/Kyiv",
    statuses: [
      { key: "booked", label: "Booked", kind: "active" },
      { key: "done", label: "Done", kind: "completed" },
    ],
    schedule: {
      daysOff: ["sat", "sun"],
      hours: { openTime: "09:00", closeTime: "18:00" },
      dayOverrides: {},
      closedDates: [],
    },
  };
}

describe("validateConfig (settings module)", () => {
  it("accepts a valid config", () => {
    expect(validateConfig(validConfig())).toEqual([]);
  });

  it("rejects an invalid timezone", () => {
    const config = validConfig();
    config.timezone = "Mars/Olympus_Mons";
    expect(validateConfig(config)).toContainEqual({
      field: "timezone",
      message: "Enter a valid IANA timezone",
    });
  });

  it("rejects empty statuses", () => {
    const config = validConfig();
    config.statuses = [];
    expect(validateConfig(config)).toContainEqual({
      field: "statuses",
      message: "Add at least one appointment status",
    });
  });

  it("rejects duplicate status keys", () => {
    const config = validConfig();
    config.statuses[1].key = config.statuses[0].key;
    expect(validateConfig(config)).toContainEqual({
      field: "statuses",
      message: "Duplicate status key: booked",
    });
  });

  it("rejects an invalid status kind", () => {
    const config = validConfig();
    config.statuses[0].kind = "archived" as StatusKind;
    expect(validateConfig(config)).toContainEqual({
      field: "statuses",
      message: "Invalid kind for status booked",
    });
  });

  it("rejects a config without a schedule", () => {
    const config = validConfig();
    delete (config as Partial<BusinessConfig>).schedule;
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "Missing schedule",
    });
  });

  it("rejects working hours that are not HH:MM", () => {
    const config = validConfig();
    config.schedule.hours.openTime = "9:00";
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "Use HH:MM for working hours",
    });
  });

  it("rejects working hours whose close is not after the open", () => {
    const config = validConfig();
    config.schedule.hours.closeTime = "09:00";
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "Close must be after open",
    });
  });

  it("rejects a break outside the working window", () => {
    const config = validConfig();
    config.schedule.hours = { openTime: "09:00", closeTime: "18:00", breakStart: "08:00", breakEnd: "09:00" };
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "Break must be inside the working hours",
    });
  });

  it("rejects a day override that ends before it starts", () => {
    const config = validConfig();
    config.schedule.dayOverrides = { sat: { openTime: "10:00", closeTime: "09:00" } };
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "Close must be after open",
    });
  });

  it("rejects an unknown weekday in daysOff", () => {
    const config = validConfig();
    config.schedule.daysOff = ["funday" as Weekday];
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "Unknown weekday: funday",
    });
  });

  it("rejects any of the removed legacy closed-date range entries", () => {
    const config = validConfig();
    config.schedule.closedDates = [{ dateFrom: "2026-12-10", dateTo: "2026-12-01" } as never];
    expect(validateConfig(config)).toContainEqual({
      field: "closedDates",
      message: "Use YYYY-MM-DD for closed dates",
    });
  });

  it("rejects a malformed closed date", () => {
    const config = validConfig();
    config.schedule.closedDates = [{ date: "2026-13-01" }];
    expect(validateConfig(config)).toContainEqual({
      field: "closedDates",
      message: "Use YYYY-MM-DD for closed dates",
    });
  });

  it("accepts concrete closed dates with an optional note", () => {
    const config = validConfig();
    config.schedule.closedDates = [{ date: "2026-12-31", note: "NYE" }, { date: "2027-01-01" }];
    expect(validateConfig(config)).toEqual([]);
  });

  it("accepts a config without the removed legacy modules field", () => {
    expect(validateConfig(validConfig())).toEqual([]);
  });
});
