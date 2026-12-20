import { describe, expect, it } from "vitest";
import { contactsPath } from "./api";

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
