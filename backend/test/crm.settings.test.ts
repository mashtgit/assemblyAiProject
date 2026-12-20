import { describe, expect, it } from "vitest";
import type { BusinessConfig } from "../src/crm/core/settings/business-config.js";
import { INDUSTRY_TEMPLATES, templateConfig } from "../src/crm/settings/industry-templates.js";
import { ACTIVE_STATUS_KEYS } from "../src/crm/core/settings/status-catalog.js";
import { validateConfig } from "../src/crm/core/settings/validators.js";

function validConfig(): BusinessConfig {
  return templateConfig("beauty_salon", "Europe/Kyiv");
}

describe("industry templates", () => {
  it("keeps the default status keys and kinds", () => {
    expect(INDUSTRY_TEMPLATES.beauty_salon.statuses.map((s) => [s.key, s.kind])).toEqual([
      ["booked", "active"],
      ["done", "completed"],
      ["cancelled", "cancelled"],
    ]);
  });
});

describe("ACTIVE_STATUS_KEYS", () => {
  it("returns only active status keys", () => {
    expect(ACTIVE_STATUS_KEYS(templateConfig("beauty_salon", "UTC"))).toEqual(["booked"]);
  });

  it("returns every active key of a custom catalog", () => {
    const config = validConfig();
    config.statuses = [
      { key: "new", label: "New", kind: "active" },
      { key: "in_progress", label: "In progress", kind: "active" },
      { key: "done", label: "Done", kind: "completed" },
    ];
    expect(ACTIVE_STATUS_KEYS(config)).toEqual(["new", "in_progress"]);
  });
});

describe("validateConfig", () => {
  it("accepts a valid config", () => {
    expect(validateConfig(validConfig())).toBeNull();
  });

  it("rejects a non-object config", () => {
    expect(validateConfig(null)).toMatchObject({ error: "config must be an object", field: "config" });
  });

  it("rejects an invalid timezone", () => {
    expect(validateConfig({ ...validConfig(), timezone: "Mars/Olympus_Mons" })).toMatchObject({
      code: "invalid_timezone",
      field: "timezone",
    });
  });

  it("rejects empty statuses", () => {
    expect(validateConfig({ ...validConfig(), statuses: [] })).toMatchObject({
      code: "empty_statuses",
      field: "statuses",
    });
  });

  it("rejects duplicate status keys", () => {
    const config = validConfig();
    config.statuses = [
      { key: "booked", label: "Booked", kind: "active" },
      { key: "booked", label: "Booked again", kind: "completed" },
    ];
    expect(validateConfig(config)).toMatchObject({
      code: "duplicate_status_key",
      field: "statuses",
    });
  });

  it("rejects an invalid status kind", () => {
    const config = validConfig();
    config.statuses = [{ key: "booked", label: "Booked", kind: "archived" as never }];
    expect(validateConfig(config)).toMatchObject({
      code: "invalid_status_kind",
      field: "statuses",
    });
  });

  it("rejects working hours that end before they start", () => {
    const config = validConfig();
    config.schedule.hours.closeTime = "09:00";
    expect(validateConfig(config)).toMatchObject({
      code: "invalid_working_hours",
      field: "workingHours",
    });
  });

  it("rejects a break outside the working window", () => {
    const config = validConfig();
    config.schedule.hours.breakStart = "08:00";
    config.schedule.hours.breakEnd = "09:00";
    expect(validateConfig(config)).toMatchObject({
      code: "invalid_working_hours",
      field: "workingHours",
    });
  });

  it("rejects any of the removed legacy closed-date range entries", () => {
    const config = validConfig();
    config.schedule.closedDates = [{ dateFrom: "2026-12-10", dateTo: "2026-12-01" } as never];
    expect(validateConfig(config)).toMatchObject({
      code: "invalid_closed_dates",
      field: "closedDates",
    });
  });

  it("rejects a malformed closed date", () => {
    const config = validConfig();
    config.schedule.closedDates = [{ date: "2026-13-01" }];
    expect(validateConfig(config)).toMatchObject({
      code: "invalid_closed_dates",
      field: "closedDates",
    });
  });

  it("accepts concrete closed dates with an optional note", () => {
    const config = validConfig();
    config.schedule.closedDates = [{ date: "2026-12-31", note: "NYE" }, { date: "2027-01-01" }];
    expect(validateConfig(config)).toBeNull();
  });

  it("rejects a day override that ends before it starts", () => {
    const config = validConfig();
    config.schedule.dayOverrides.sat = { openTime: "10:00", closeTime: "09:00" };
    expect(validateConfig(config)).toMatchObject({
      code: "invalid_working_hours",
      field: "workingHours",
    });
  });

  it("ignores the removed legacy modules field", () => {
    const config = { ...validConfig(), modules: { vehicles: "yes" } } as unknown as BusinessConfig;
    expect(validateConfig(config)).toBeNull();
  });
});
