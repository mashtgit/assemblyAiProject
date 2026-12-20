import { describe, expect, it } from "vitest";
import { INDUSTRY_KEYS, contactsPath, industryLabel, isIndustryKey } from "./api";

describe("crm url builders", () => {
  it("escapes the business id and the search query", () => {
    expect(contactsPath("b1", "x")).toBe("/api/businesses/b1/contacts?q=x");
    expect(contactsPath("b/1", "a b&c=1")).toBe(
      "/api/businesses/b%2F1/contacts?q=a%20b%26c%3D1",
    );
  });

  it("omits a blank query", () => {
    expect(contactsPath("b1")).toBe("/api/businesses/b1/contacts");
    expect(contactsPath("b1", "  ")).toBe("/api/businesses/b1/contacts");
  });
});

describe("industry helpers", () => {
  it("exposes exactly the two supported industries", () => {
    expect(INDUSTRY_KEYS).toEqual(["beauty_salon", "auto_service"]);
  });

  it("guards unknown values", () => {
    expect(isIndustryKey("beauty_salon")).toBe(true);
    expect(isIndustryKey("auto_service")).toBe(true);
    expect(isIndustryKey("restaurant")).toBe(false);
    expect(isIndustryKey(null)).toBe(false);
  });

  it("maps keys to labels", () => {
    expect(industryLabel("beauty_salon")).toBe("Beauty salon");
    expect(industryLabel("auto_service")).toBe("Auto service");
  });
});
