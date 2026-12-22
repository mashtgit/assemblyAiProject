import { describe, expect, it } from "vitest";
import { isFuelServiceable, isMakeServiceable, readFuelTypes, readMakes, validateFuelTypes, validateMakes } from "./config";

describe("readMakes", () => {
  it("reads absent makes as undefined", () => {
    expect(readMakes(undefined)).toBeUndefined();
    expect(readMakes(null)).toBeUndefined();
    expect(readMakes({})).toBeUndefined();
  });

  it("treats a non-array makes as absent", () => {
    expect(readMakes({ makes: "Toyota" })).toBeUndefined();
    expect(readMakes({ makes: 42 })).toBeUndefined();
  });

  it("keeps only string items", () => {
    expect(readMakes({ makes: ["Toyota", 42, "Ford"] })).toEqual(["Toyota", "Ford"]);
  });
});

describe("isMakeServiceable", () => {
  it("returns true when makes is absent", () => {
    expect(isMakeServiceable({}, "Toyota")).toBe(true);
  });

  it("matches the whitelist case-insensitively with trimming", () => {
    const config = { makes: ["Toyota", "Ford"] };
    expect(isMakeServiceable(config, "toyota")).toBe(true);
    expect(isMakeServiceable(config, "  toyota  ")).toBe(true);
    expect(isMakeServiceable(config, "FORD")).toBe(true);
    expect(isMakeServiceable(config, "BMW")).toBe(false);
  });

  it("returns false for a null or blank make when a whitelist exists", () => {
    const config = { makes: ["Toyota"] };
    expect(isMakeServiceable(config, null)).toBe(false);
    expect(isMakeServiceable(config, undefined)).toBe(false);
    expect(isMakeServiceable(config, "")).toBe(false);
    expect(isMakeServiceable(config, "  ")).toBe(false);
  });
});

describe("validateMakes", () => {
  it("accepts absent makes", () => {
    expect(validateMakes({})).toEqual([]);
  });

  it("accepts a valid whitelist", () => {
    expect(validateMakes({ makes: ["Toyota", "Ford"] })).toEqual([]);
  });

  it("rejects a non-array makes", () => {
    expect(validateMakes({ makes: "Toyota" })).toEqual([
      { field: "makes", message: "Makes must be 1-100 characters" },
    ]);
  });

  it("rejects a non-string or oversized item", () => {
    expect(validateMakes({ makes: ["Toyota", 42] })).toEqual([
      { field: "makes", message: "Makes must be 1-100 characters" },
    ]);
    expect(validateMakes({ makes: [""] })).toEqual([
      { field: "makes", message: "Makes must be 1-100 characters" },
    ]);
    expect(validateMakes({ makes: ["a".repeat(101)] })).toEqual([
      { field: "makes", message: "Makes must be 1-100 characters" },
    ]);
  });

  it("rejects a case-insensitive duplicate", () => {
    expect(validateMakes({ makes: ["Toyota", "toyota"] })).toEqual([
      { field: "makes", message: "Duplicate make: toyota" },
    ]);
  });
});

describe("readFuelTypes", () => {
  it("reads absent/non-array as undefined and keeps only strings", () => {
    expect(readFuelTypes(null)).toBeUndefined();
    expect(readFuelTypes({})).toBeUndefined();
    expect(readFuelTypes({ fuelTypes: "Gasoline" })).toBeUndefined();
    expect(readFuelTypes({ fuelTypes: ["Gasoline", 42, "Diesel"] })).toEqual(["Gasoline", "Diesel"]);
  });
});

describe("isFuelServiceable", () => {
  it("returns true when fuelTypes is absent and matches case-insensitively otherwise", () => {
    expect(isFuelServiceable({}, "Gasoline")).toBe(true);
    const config = { fuelTypes: ["Gasoline", "Diesel"] };
    expect(isFuelServiceable(config, " diesel ")).toBe(true);
    expect(isFuelServiceable(config, "LPG")).toBe(false);
    expect(isFuelServiceable(config, null)).toBe(false);
  });
});

describe("validateFuelTypes", () => {
  it("accepts absent/valid and rejects invalid or duplicate fuel types", () => {
    expect(validateFuelTypes({})).toEqual([]);
    expect(validateFuelTypes({ fuelTypes: ["Gasoline"] })).toEqual([]);
    expect(validateFuelTypes({ fuelTypes: [""] })).toEqual([
      { field: "fuelTypes", message: "Fuel types must be 1-100 characters" },
    ]);
    expect(validateFuelTypes({ fuelTypes: ["Gasoline", "gasoline"] })).toEqual([
      { field: "fuelTypes", message: "Duplicate fuel type: gasoline" },
    ]);
  });
});
