import { describe, expect, it, vi, afterEach } from "vitest";
import {
  ValidationError,
  isAccountSid,
  isAuthToken,
  isE164,
  normalizeE164,
  validateAccountSid,
  validateAuthToken,
  validateE164,
  liveCheckTwilioCreds,
} from "../src/validators/twilio.js";

const GOOD_SID = "AC" + "a".repeat(32);
const GOOD_TOKEN = "0".repeat(32);
const GOOD_E164 = "+14143386255";

describe("isAccountSid", () => {
  it("accepts AC + 32 hex (lowercase)", () => {
    expect(isAccountSid(GOOD_SID)).toBe(true);
  });
  it("accepts AC + 32 hex (uppercase)", () => {
    expect(isAccountSid("AC" + "A".repeat(32))).toBe(true);
  });
  it("accepts AC + 32 hex (mixed case)", () => {
    expect(isAccountSid("AC" + "abcdef0123456789ABCDEF0123456789")).toBe(true);
  });
  it("rejects wrong prefix", () => {
    expect(isAccountSid("AB" + "a".repeat(32))).toBe(false);
  });
  it("rejects 33 hex chars total", () => {
    expect(isAccountSid("AC" + "a".repeat(31))).toBe(false);
    expect(isAccountSid("AC" + "a".repeat(33))).toBe(false);
  });
  it("rejects non-hex characters", () => {
    expect(isAccountSid("AC" + "g".repeat(32))).toBe(false);
  });
  it("rejects whitespace", () => {
    expect(isAccountSid(" " + GOOD_SID)).toBe(false);
    expect(isAccountSid(GOOD_SID + " ")).toBe(false);
  });
  it("rejects non-string", () => {
    expect(isAccountSid(undefined)).toBe(false);
    expect(isAccountSid(123)).toBe(false);
  });
});

describe("isAuthToken", () => {
  it("accepts 32 hex", () => {
    expect(isAuthToken(GOOD_TOKEN)).toBe(true);
  });
  it("rejects 31 / 33 hex", () => {
    expect(isAuthToken("0".repeat(31))).toBe(false);
    expect(isAuthToken("0".repeat(33))).toBe(false);
  });
  it("rejects non-hex", () => {
    expect(isAuthToken("g".repeat(32))).toBe(false);
  });
  it("rejects AC-prefixed (SID-style) — too long, not 32 hex", () => {
    expect(isAuthToken("AC" + "0".repeat(32))).toBe(false);
  });
});

describe("isE164", () => {
  it("accepts a real E.164 (US 11 digits)", () => {
    expect(isE164(GOOD_E164)).toBe(true);
  });
  it("accepts minimum 7 digits", () => {
    expect(isE164("+1234567")).toBe(true);
  });
  it("accepts maximum 15 digits", () => {
    expect(isE164("+" + "1".repeat(15))).toBe(true);
  });
  it("rejects missing +", () => {
    expect(isE164("14143386255")).toBe(false);
  });
  it("rejects leading 0 after +", () => {
    expect(isE164("+0123456")).toBe(false);
  });
  it("rejects 6 digits total (too few)", () => {
    expect(isE164("+123456")).toBe(false);
  });
  it("rejects 16 digits total (too many)", () => {
    expect(isE164("+" + "1".repeat(16))).toBe(false);
  });
  it("rejects letters", () => {
    expect(isE164("+1414338625a")).toBe(false);
  });
  it("rejects spaces inside", () => {
    expect(isE164("+1 414 338 6255")).toBe(false);
  });
});

describe("normalizeE164", () => {
  it("strips spaces, dashes, parens, dots", () => {
    expect(normalizeE164("+1 (414) 338-6255")).toBe(GOOD_E164);
    expect(normalizeE164("+1.414.338.6255")).toBe(GOOD_E164);
  });
  it("throws ValidationError for non-E.164", () => {
    expect(() => normalizeE164("garbage")).toThrow(ValidationError);
  });
});

describe("validateAccountSid", () => {
  it("trims and returns a valid SID", () => {
    expect(validateAccountSid("  " + GOOD_SID + "  ")).toBe(GOOD_SID);
  });
  it("throws on empty", () => {
    expect(() => validateAccountSid("")).toThrow(ValidationError);
    expect(() => validateAccountSid("   ")).toThrow(ValidationError);
  });
  it("throws on wrong prefix with 'AC' hint", () => {
    try { validateAccountSid("XX" + "a".repeat(32)); }
    catch (e) {
      expect((e as ValidationError).code).toBe("wrong_prefix");
      expect((e as Error).message).toMatch(/AC/);
    }
  });
  it("throws on wrong length with actual length", () => {
    try { validateAccountSid("AC" + "a".repeat(10)); }
    catch (e) {
      expect((e as ValidationError).code).toBe("wrong_length");
      expect((e as Error).message).toMatch(/12/);
    }
  });
  it("throws on non-hex", () => {
    try { validateAccountSid("AC" + "g".repeat(32)); }
    catch (e) {
      expect((e as ValidationError).code).toBe("non_hex");
    }
  });
  it("error includes field=accountSid", () => {
    try { validateAccountSid(""); }
    catch (e) { expect((e as ValidationError).field).toBe("accountSid"); }
  });
});

describe("validateAuthToken", () => {
  it("trims and returns a valid token", () => {
    expect(validateAuthToken("  " + GOOD_TOKEN + "  ")).toBe(GOOD_TOKEN);
  });
  it("throws on empty", () => {
    expect(() => validateAuthToken("")).toThrow(ValidationError);
  });
  it("throws on wrong length", () => {
    try { validateAuthToken("0".repeat(31)); }
    catch (e) {
      expect((e as ValidationError).code).toBe("wrong_length");
      expect((e as Error).message).toMatch(/31/);
    }
  });
  it("throws on non-hex", () => {
    try { validateAuthToken("g".repeat(32)); }
    catch (e) { expect((e as ValidationError).code).toBe("non_hex"); }
  });
  it("error includes field=authToken", () => {
    try { validateAuthToken(""); }
    catch (e) { expect((e as ValidationError).field).toBe("authToken"); }
  });
});

describe("validateE164", () => {
  it("trims and returns a valid number", () => {
    expect(validateE164("  " + GOOD_E164 + "  ")).toBe(GOOD_E164);
  });
  it("throws on empty (field=phoneNumber, code=required)", () => {
    try { validateE164(""); }
    catch (e) {
      expect((e as ValidationError).field).toBe("phoneNumber");
      expect((e as ValidationError).code).toBe("required");
    }
  });
  it("throws on missing +", () => {
    try { validateE164("14143386255"); }
    catch (e) { expect((e as ValidationError).code).toBe("missing_plus"); }
  });
  it("throws on leading 0", () => {
    try { validateE164("+0123456"); }
    catch (e) { expect((e as ValidationError).code).toBe("leading_zero"); }
  });
  it("throws on too few digits", () => {
    try { validateE164("+123456"); }
    catch (e) { expect((e as ValidationError).code).toBe("too_few_digits"); }
  });
  it("throws on too many digits", () => {
    try { validateE164("+" + "1".repeat(16)); }
    catch (e) { expect((e as ValidationError).code).toBe("too_many_digits"); }
  });
  it("throws on non-digits", () => {
    try { validateE164("+1414338a255"); }
    catch (e) { expect((e as ValidationError).code).toBe("non_digit"); }
  });
});

describe("liveCheckTwilioCreds", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("resolves on 200", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await expect(liveCheckTwilioCreds("https://api.twilio.com", GOOD_SID, GOOD_TOKEN)).resolves.toBeUndefined();
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe(`https://api.twilio.com/2010-04-01/Accounts/${GOOD_SID}.json`);
    const expectedAuth = "Basic " + Buffer.from(`${GOOD_SID}:${GOOD_TOKEN}`).toString("base64");
    expect((calledInit as RequestInit).headers).toMatchObject({ authorization: expectedAuth });
  });

  it("throws invalid_credentials on 401", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 401 })) as unknown as typeof fetch;
    try { await liveCheckTwilioCreds("https://api.twilio.com", GOOD_SID, GOOD_TOKEN); }
    catch (e) {
      expect((e as ValidationError).code).toBe("invalid_credentials");
      expect((e as Error).message).toMatch(/SID or Auth Token/i);
    }
  });

  it("throws account_suspended on 403", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 403 })) as unknown as typeof fetch;
    try { await liveCheckTwilioCreds("https://api.twilio.com", GOOD_SID, GOOD_TOKEN); }
    catch (e) { expect((e as ValidationError).code).toBe("account_suspended"); }
  });

  it("throws twilio_error on 500", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("boom", { status: 500 })) as unknown as typeof fetch;
    try { await liveCheckTwilioCreds("https://api.twilio.com", GOOD_SID, GOOD_TOKEN); }
    catch (e) {
      expect((e as ValidationError).code).toBe("twilio_error");
      expect((e as Error).message).toMatch(/500/);
    }
  });

  it("throws twilio_unreachable on network failure", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;
    try { await liveCheckTwilioCreds("https://api.twilio.com", GOOD_SID, GOOD_TOKEN); }
    catch (e) {
      expect((e as ValidationError).code).toBe("twilio_unreachable");
      expect((e as Error).message).toMatch(/ECONNREFUSED/);
    }
  });
});
