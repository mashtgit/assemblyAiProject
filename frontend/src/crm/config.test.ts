import { describe, expect, it } from "vitest";
import { validateConfig } from "./config";
import { zonedDateTimeToIso } from "./time";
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

describe("validateConfig", () => {
  it("accepts a valid config", () => {
    expect(validateConfig(validConfig())).toEqual([]);
  });

  it("rejects an invalid status kind", () => {
    const config = validConfig();
    config.statuses[0].kind = "archived" as StatusKind;
    expect(validateConfig(config)).toContainEqual(expect.objectContaining({ field: "statuses" }));
  });

  it("rejects empty statuses", () => {
    const config = validConfig();
    config.statuses = [];
    expect(validateConfig(config)).toContainEqual(expect.objectContaining({ field: "statuses" }));
  });

  it("rejects duplicate status keys", () => {
    const config = validConfig();
    config.statuses[1].key = config.statuses[0].key;
    expect(validateConfig(config)).toContainEqual(expect.objectContaining({ field: "statuses" }));
  });

  it("rejects a working-hours range whose end is not after its start", () => {
    const config = validConfig();
    config.workingHours.mon[0].end = "09:00";
    expect(validateConfig(config)).toContainEqual(expect.objectContaining({ field: "workingHours" }));
  });

  it("rejects an invalid timezone", () => {
    const config = validConfig();
    config.timezone = "Mars/Olympus_Mons";
    expect(validateConfig(config)).toContainEqual(expect.objectContaining({ field: "timezone" }));
  });
});

describe("zonedDateTimeToIso", () => {
  it("converts datetime-local values using the business timezone", () => {
    expect(zonedDateTimeToIso("2026-01-15T10:00", "Europe/Kyiv")).toBe("2026-01-15T08:00:00.000Z");
    expect(zonedDateTimeToIso("2026-07-15T10:00", "Europe/Kyiv")).toBe("2026-07-15T07:00:00.000Z");
  });
});
