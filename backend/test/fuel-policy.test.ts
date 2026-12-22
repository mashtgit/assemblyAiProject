import { describe, expect, it } from "vitest";
import { isFuelServiceable } from "../src/crm/templates/auto-service/config.js";

describe("isFuelServiceable", () => {
  it("allows any fuel when the business has no fuel types list", () => {
    expect(isFuelServiceable({}, "Gasoline")).toBe(true);
  });

  it("matches fuel types case-insensitively with trimming", () => {
    expect(isFuelServiceable({ fuelTypes: ["Gasoline", "Diesel"] }, "  gasoline ")).toBe(true);
  });

  it("rejects a fuel type outside the serviced list", () => {
    expect(isFuelServiceable({ fuelTypes: ["Gasoline"] }, "Diesel")).toBe(false);
  });

  it("rejects a missing fuel type when a list is set", () => {
    expect(isFuelServiceable({ fuelTypes: ["Gasoline"] }, null)).toBe(false);
  });
});
