import { describe, expect, it } from "vitest";
import { isMakeServiceable } from "../src/crm/templates/auto-service/config.js";

describe("isMakeServiceable", () => {
  it("allows any make when the business has no makes list", () => {
    expect(isMakeServiceable({}, "Lada")).toBe(true);
  });

  it("matches makes case-insensitively with trimming", () => {
    expect(isMakeServiceable({ makes: ["Toyota", "Mercedes-Benz"] }, "  toyota ")).toBe(true);
  });

  it("rejects a make outside the serviced list", () => {
    expect(isMakeServiceable({ makes: ["Toyota"] }, "Lada")).toBe(false);
  });

  it("rejects a missing make when a list is set", () => {
    expect(isMakeServiceable({ makes: ["Toyota"] }, null)).toBe(false);
  });
});
