import { describe, expect, it } from "vitest";
import {
  getTemplateUi,
  industryLabel,
  isTemplateKey,
  templateKeys,
  templateOptions,
  validateConfigForIndustry,
} from "./index";
import type { BusinessConfig } from "../core/types";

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

describe("template registry", () => {
  it("orders beauty first then auto with friendly labels", () => {
    expect(templateOptions()).toEqual([
      { key: "beauty_salon", label: "Beauty salon" },
      { key: "auto_service", label: "Auto service" },
    ]);
    expect(templateKeys()).toEqual(["beauty_salon", "auto_service"]);
  });

  it("returns the UI definition for a known key", () => {
    expect(getTemplateUi("auto_service")?.label).toBe("Auto service");
    expect(getTemplateUi("beauty_salon")?.label).toBe("Beauty salon");
    expect(getTemplateUi("restaurant")).toBeUndefined();
  });

  it("falls back to the raw key for an unknown label", () => {
    expect(industryLabel("restaurant")).toBe("restaurant");
    expect(industryLabel("beauty_salon")).toBe("Beauty salon");
  });

  it("guards template keys", () => {
    expect(isTemplateKey("beauty_salon")).toBe(true);
    expect(isTemplateKey("auto_service")).toBe(true);
    expect(isTemplateKey("restaurant")).toBe(false);
    expect(isTemplateKey(null)).toBe(false);
  });

  it("merges base validation with the template-specific makes rules", () => {
    expect(validateConfigForIndustry("auto_service", {
      ...validConfig(),
      makes: ["Toyota", "toyota"],
    } as BusinessConfig & { makes?: string[] }))
      .toContainEqual({ field: "makes", message: "Duplicate make: toyota" });
    expect(validateConfigForIndustry("beauty_salon", validConfig())).toEqual([]);
  });

  it("merges fuel type validation for auto_service", () => {
    expect(validateConfigForIndustry("auto_service", {
      ...validConfig(),
      makes: ["Toyota"],
      fuelTypes: ["Gasoline", "gasoline"],
    } as BusinessConfig & { makes?: string[]; fuelTypes?: string[] }))
      .toContainEqual({ field: "fuelTypes", message: "Duplicate fuel type: gasoline" });
  });
});
