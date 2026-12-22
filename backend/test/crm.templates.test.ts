import { describe, expect, it } from "vitest";
import {
  activeStatusKeys,
  defaultTemplateConfig,
  getTemplate,
  templateKeys,
  templateLabel,
  templateConfig,
  validateBusinessConfig,
  validateConfig,
  validateTemplateConfigForIndustry,
} from "../src/crm/templates/index.js";

describe("template registry", () => {
  it("exposes exactly beauty_salon and auto_service", () => {
    expect(templateKeys()).toEqual(["beauty_salon", "auto_service"]);
  });

  it("labels each template", () => {
    expect(getTemplate("beauty_salon")?.label).toBe("Beauty salon");
    expect(getTemplate("auto_service")?.label).toBe("Auto service");
    expect(templateLabel("restaurant")).toBe("restaurant");
  });

  it("gives auto_service its full module set", () => {
    expect(getTemplate("auto_service")?.modules).toEqual([
      "contacts", "staff", "services", "appointments", "journal", "vehicles", "repair_orders",
    ]);
  });

  it("omits the timezone from default config and includes auto makes", () => {
    expect(defaultTemplateConfig("auto_service")).not.toHaveProperty("timezone");
    expect((defaultTemplateConfig("auto_service") as { makes?: string[] }).makes).toContain("Toyota");
  });

  it("returns a fresh deep clone from defaultTemplateConfig", () => {
    const first = defaultTemplateConfig("auto_service") as { makes: string[]; statuses: { label: string }[] };
    first.makes[0] = "Hacked";
    first.statuses[0].label = "Hacked";
    expect((defaultTemplateConfig("auto_service") as { makes: string[] }).makes[0]).toBe("Toyota");
  });

  it("rejects duplicate makes by industry", () => {
    expect(validateTemplateConfigForIndustry("auto_service", { ...defaultTemplateConfig("auto_service"), makes: ["Toyota", " toyota "] }))
      .toMatchObject({ code: "duplicate_make", field: "makes" });
  });

  it("rejects an empty make by industry", () => {
    expect(validateTemplateConfigForIndustry("auto_service", { ...defaultTemplateConfig("auto_service"), makes: [""] }))
      .toMatchObject({ code: "invalid_makes", field: "makes" });
  });

  it("includes default fuel types and clones them", () => {
    expect((defaultTemplateConfig("auto_service") as { fuelTypes?: string[] }).fuelTypes).toContain("Gasoline");
    const first = defaultTemplateConfig("auto_service") as { fuelTypes: string[] };
    first.fuelTypes[0] = "Hacked";
    expect((defaultTemplateConfig("auto_service") as { fuelTypes?: string[] }).fuelTypes?.[0]).toBe("Gasoline");
  });

  it("rejects duplicate fuel types by industry", () => {
    expect(validateTemplateConfigForIndustry("auto_service", { ...defaultTemplateConfig("auto_service"), fuelTypes: ["Gasoline", " gasoline "] }))
      .toMatchObject({ code: "duplicate_fuel_type", field: "fuelTypes" });
  });

  it("rejects an empty fuel type by industry", () => {
    expect(validateTemplateConfigForIndustry("auto_service", { ...defaultTemplateConfig("auto_service"), fuelTypes: [""] }))
      .toMatchObject({ code: "invalid_fuel_types", field: "fuelTypes" });
  });

  it("rejects an unregistered industry with the right field", () => {
    expect(validateBusinessConfig("restaurant", {})).toMatchObject({
      code: "invalid_industry",
      field: "industry",
    });
    expect(validateTemplateConfigForIndustry("restaurant", {})).toMatchObject({
      code: "invalid_industry",
      field: "industryKey",
    });
  });

  it("stops the base validator from validating makes", () => {
    expect(validateConfig({ ...templateConfig("beauty_salon", "UTC"), makes: 123 })).toBeNull();
  });
});

describe("templateConfig", () => {
  it("applies the requested timezone", () => {
    expect(templateConfig("beauty_salon", "Europe/Kyiv").timezone).toBe("Europe/Kyiv");
  });

  it("returns a deep copy: mutating the result does not touch the template", () => {
    const first = templateConfig("auto_service", "UTC") as { makes: string[]; statuses: { label: string }[] };
    first.makes[0] = "x";
    first.statuses[0].label = "x";
    expect((templateConfig("auto_service", "UTC") as { makes: string[] }).makes[0]).toBe("Toyota");
  });
});

describe("activeStatusKeys", () => {
  it("returns only active keys, in order", () => {
    expect(activeStatusKeys(templateConfig("beauty_salon", "Europe/Kyiv"))).toEqual(["booked"]);
    expect(activeStatusKeys(templateConfig("auto_service", "Europe/Kyiv"))).toEqual(["booked"]);
  });
});
