import { describe, expect, it } from "vitest";
import type { BusinessConfig } from "../src/crm/settings/business-config.js";
import { INDUSTRY_TEMPLATES, templateConfig } from "../src/crm/settings/industry-templates.js";
import { ACTIVE_STATUS_KEYS } from "../src/crm/settings/status-catalog.js";
import { validateConfig } from "../src/crm/settings/validators.js";

function validConfig(): BusinessConfig {
  return templateConfig("beauty_salon", "Europe/Kyiv");
}

describe("industry templates", () => {
  it("keeps the vehicles module off for beauty and on for auto", () => {
    expect(INDUSTRY_TEMPLATES.beauty_salon.modules.vehicles).toBe(false);
    expect(INDUSTRY_TEMPLATES.auto_service.modules.vehicles).toBe(true);
  });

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

  it("rejects invalid working hours", () => {
    const config = validConfig();
    config.workingHours.mon = [{ start: "18:00", end: "09:00" }];
    expect(validateConfig(config)).toMatchObject({
      code: "invalid_working_hours",
      field: "workingHours",
    });
  });

  it("rejects a non-boolean vehicles flag", () => {
    const config = validConfig();
    config.modules = { vehicles: "yes" as never };
    expect(validateConfig(config)).toMatchObject({
      error: "modules.vehicles must be a boolean",
      field: "modules",
    });
  });
});
