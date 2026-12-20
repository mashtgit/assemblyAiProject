import { describe, expect, it } from "vitest";
import { isMakeServiceable, readMakes, validateMakes } from "./config";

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
