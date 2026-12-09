import { describe, expect, it } from "vitest";
import { validateConfig } from "./config";
import type { BusinessConfig, StatusKind } from "./types";

function validConfig(): BusinessConfig {
  return {
    timezone: "Europe/Kyiv",
    statuses: [
      { key: "booked", label: "Booked", kind: "active" },
      { key: "done", label: "Done", kind: "completed" },
    ],
    workingHours: {
      mon: [{ start: "09:00", end: "18:00" }],
      tue: [{ start: "09:00", end: "18:00" }],
      wed: [{ start: "09:00", end: "18:00" }],
      thu: [{ start: "09:00", end: "18:00" }],
      fri: [{ start: "09:00", end: "18:00" }],
      sat: [],
      sun: [],
    },
    modules: { vehicles: false },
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

  it("rejects missing working hours for a weekday", () => {
    const config = validConfig();
    delete (config.workingHours as Partial<typeof config.workingHours>).mon;
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "Missing working hours for mon",
    });
  });

  it("rejects a working-hours range that is not HH:MM", () => {
    const config = validConfig();
    config.workingHours.mon[0].start = "9:00";
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "Use HH:MM for mon working hours",
    });
  });

  it("rejects a working-hours range whose end is not after its start", () => {
    const config = validConfig();
    config.workingHours.mon[0].end = "09:00";
    expect(validateConfig(config)).toContainEqual({
      field: "workingHours",
      message: "End must be after start for mon",
    });
  });

  it("rejects a non-boolean vehicles flag", () => {
    const config = validConfig();
    config.modules = { vehicles: "yes" as never };
    expect(validateConfig(config)).toContainEqual({
      field: "modules",
      message: "Vehicles module must be a boolean",
    });
  });
});
