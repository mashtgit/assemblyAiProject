import { describe, expect, it } from "vitest";
import { isE164, messageForBackendError, validateE164 } from "./index";

// Mirror of backend/src/validators/twilio.ts — front/back regexes must stay byte-identical.
describe("frontend e164", () => {
  it("accepts a valid number", () => expect(isE164("+14143386255")).toBe(true));

  it("rejects missing plus, letters, leading zero and bad lengths", () => {
    expect(isE164("14143386255")).toBe(false);
    expect(isE164("+14a43386255")).toBe(false);
    expect(isE164("+04143386255")).toBe(false);
    expect(isE164("+123456")).toBe(false);
    expect(isE164("+1234567890123456")).toBe(false);
    expect(isE164("")).toBe(false);
    expect(isE164(null)).toBe(false);
  });

  it("validateE164 trims and returns the number", () => {
    expect(validateE164("  +14143386255 ")).toBe("+14143386255");
  });

  it("messageForBackendError maps known codes and falls back", () => {
    expect(messageForBackendError("invalid_credentials", "fallback")).toContain("Account SID");
    expect(messageForBackendError("nope", "fallback")).toBe("fallback");
  });
});
