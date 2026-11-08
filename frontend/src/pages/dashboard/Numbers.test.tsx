import { describe, expect, it } from "vitest";
import { formatAccount, normalizePhoneRow } from "../../components/NumberConnect";

describe("legacy GET tolerance", () => {
  it("normalizes rows without an account field to null", () => {
    const row = normalizePhoneRow({
      id: "pn1",
      phoneNumber: "+14143386255",
      friendlyName: null,
      status: "active",
      twilioSid: null,
      callerNameLookup: false,
    });
    expect(row.account).toBeNull();
    expect(row.phoneNumber).toBe("+14143386255");
  });
});

describe("account mask column", () => {
  it("renders masked SID plus last4", () => {
    expect(formatAccount({ accountSidMasked: "AC1234…****", last4: "abcd", label: null })).toBe(
      "AC1234…**** ····abcd",
    );
  });

  it("falls back to masked SID alone and to — without account", () => {
    expect(formatAccount({ accountSidMasked: "AC1234…****", last4: null, label: null })).toBe("AC1234…****");
    expect(formatAccount(null)).toBe("—");
    expect(formatAccount(undefined)).toBe("—");
  });
});
