import { describe, expect, it } from "vitest";
import {
  INDUSTRY_TEMPLATES,
  activeStatusKeys,
  templateConfig,
  type IndustryKey,
} from "../src/crm/templates/index.js";

const industries: IndustryKey[] = ["beauty_salon", "auto_service"];

describe("INDUSTRY_TEMPLATES", () => {
  it("has exactly the two industry templates", () => {
    expect(Object.keys(INDUSTRY_TEMPLATES)).toEqual(["beauty_salon", "auto_service"]);
  });

  it.each(industries)("%s has exactly 3 known statuses", (industry) => {
    const statuses = INDUSTRY_TEMPLATES[industry].statuses;
    expect(statuses).toHaveLength(3);
    expect(statuses.map((s) => s.key)).toEqual(["booked", "done", "cancelled"]);
    expect(statuses.every((s) => ["active", "completed", "cancelled"].includes(s.kind))).toBe(true);
  });

  it.each(industries)("%s has the fixed schedule", (industry) => {
    const expected = industry === "beauty_salon"
      ? {
          daysOff: ["sun"],
          hours: { openTime: "09:00", closeTime: "18:00" },
          dayOverrides: { sat: { openTime: "10:00", closeTime: "15:00" } },
          closedDates: [],
        }
      : {
          daysOff: ["sun"],
          hours: { openTime: "08:00", closeTime: "17:00" },
          dayOverrides: { sat: { openTime: "09:00", closeTime: "13:00" } },
          closedDates: [],
        };
    expect(INDUSTRY_TEMPLATES[industry].schedule).toEqual(expected);
  });

});

describe("templateConfig", () => {
  it("applies the requested timezone", () => {
    expect(templateConfig("beauty_salon", "Europe/Kyiv").timezone).toBe("Europe/Kyiv");
  });

  it("returns a deep copy: mutating the result does not touch the template", () => {
    const before = JSON.stringify(INDUSTRY_TEMPLATES);
    const result = templateConfig("beauty_salon", "Europe/Kyiv");
    result.statuses[0].label = "x";
    result.schedule.hours.openTime = "00:00";
    expect(JSON.stringify(INDUSTRY_TEMPLATES)).toBe(before);
  });
});

describe("activeStatusKeys", () => {
  it("returns only active keys, in order", () => {
    expect(activeStatusKeys(templateConfig("beauty_salon", "Europe/Kyiv"))).toEqual(["booked"]);
    expect(activeStatusKeys(templateConfig("auto_service", "Europe/Kyiv"))).toEqual(["booked"]);
  });

  it("filters a custom config by kind, preserving order", () => {
    const config = templateConfig("beauty_salon", "UTC");
    config.statuses = [
      { key: "done", label: "Done", kind: "completed" },
      { key: "new", label: "New", kind: "active" },
      { key: "cancelled", label: "Cancelled", kind: "cancelled" },
      { key: "in_progress", label: "In progress", kind: "active" },
    ];
    expect(activeStatusKeys(config)).toEqual(["new", "in_progress"]);
  });
});
