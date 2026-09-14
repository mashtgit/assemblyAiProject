import { describe, expect, it } from "vitest";
import {
  normalizeOptParam,
  isNanp,
  shouldLookupCallerName,
  parseCallPrice,
  parseDirectionParam,
} from "../src/twilio/callDetails.js";

describe("normalizeOptParam", () => {
  it("trims and returns non-empty strings", () => {
    expect(normalizeOptParam("  US ")).toBe("US");
  });
  it("maps undefined, null, empty and whitespace-only to null", () => {
    expect(normalizeOptParam(undefined)).toBeNull();
    expect(normalizeOptParam(null)).toBeNull();
    expect(normalizeOptParam("")).toBeNull();
    expect(normalizeOptParam("   ")).toBeNull();
  });
});

describe("isNanp", () => {
  it("accepts +1 NANP numbers", () => {
    expect(isNanp("+14143386255")).toBe(true);
  });
  it("rejects non-NANP and garbage", () => {
    expect(isNanp("+995555123456")).toBe(false);
    expect(isNanp("")).toBe(false);
    expect(isNanp("undefined")).toBe(false);
  });
});

describe("shouldLookupCallerName", () => {
  it("is true only when name missing, flag on, NANP from", () => {
    expect(shouldLookupCallerName(null, true, "+14143386255")).toBe(true);
    expect(shouldLookupCallerName("SMITH,JOHN", true, "+14143386255")).toBe(false);
    expect(shouldLookupCallerName(null, false, "+14143386255")).toBe(false);
    expect(shouldLookupCallerName(null, true, "+995555123456")).toBe(false);
    expect(shouldLookupCallerName(null, true, "")).toBe(false);
  });
});

describe("parseCallPrice", () => {
  it("passes through Twilio price strings", () => {
    expect(parseCallPrice({ price: "-0.03000", price_unit: "USD" }))
      .toEqual({ cost: "-0.03000", costUnit: "USD" });
  });
  it("returns null when price is missing (call too fresh)", () => {
    expect(parseCallPrice({ price: null, price_unit: "USD" })).toBeNull();
    expect(parseCallPrice({})).toBeNull();
  });
});

describe("parseDirectionParam", () => {
  it("accepts inbound/outbound and defaults missing to all", () => {
    expect(parseDirectionParam(undefined)).toBe("all");
    expect(parseDirectionParam("inbound")).toBe("inbound");
    expect(parseDirectionParam("outbound")).toBe("outbound");
  });
  it("throws with code invalid_direction on anything else", () => {
    try { parseDirectionParam("sideways"); expect.unreachable(); }
    catch (e) {
      expect((e as { code?: string }).code).toBe("invalid_direction");
    }
  });
});
