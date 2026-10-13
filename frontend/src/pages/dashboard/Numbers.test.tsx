import { describe, expect, it } from "vitest";
import { messageForBackendError } from "../../lib/validators";
import { canAddNumber, fieldForBackendField, formatAccount, normalizePhoneRow, toastForAddResult } from "./Numbers";

const SID = "AC" + "a1".repeat(16);
const TOKEN = "b2".repeat(16);

describe("single-number form validation", () => {
  it("enables Add only when phone, SID and token are all valid", () => {
    expect(canAddNumber("+14143386255", SID, TOKEN)).toBe(true);
  });

  it("disables Add on bad phone, SID, token or blanks", () => {
    expect(canAddNumber("14143386255", SID, TOKEN)).toBe(false);
    expect(canAddNumber("+14143386255", "bad", TOKEN)).toBe(false);
    expect(canAddNumber("+14143386255", SID, "short")).toBe(false);
    expect(canAddNumber("", "", "")).toBe(false);
    expect(canAddNumber("  +14143386255  ", ` ${SID} `, TOKEN)).toBe(true);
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

describe("add-result toast branch", () => {
  it("warns on foreign_webhook, succeeds on ok", () => {
    const warn = toastForAddResult("foreign_webhook", "+14143386255");
    expect(warn.kind).toBe("warn");
    expect(warn.message).toContain("foreign webhook");
    expect(warn.message).toMatch(/not routed/i);
    expect(warn.message).toContain("+14143386255");
    const ok = toastForAddResult("ok", "+14143386255");
    expect(ok.kind).toBe("success");
    expect(ok.message).toBe("Added +14143386255");
  });

  it("defaults missing status (old backend {results}, no result) to success, never throws", () => {
    const t = toastForAddResult(undefined, "+14143386255");
    expect(t.kind).toBe("success");
    expect(t.message).toBe("Added +14143386255");
  });
});

describe("field-scoped form errors", () => {
  it("maps backend fields to inputs, unknown/absent to message-only", () => {
    expect(fieldForBackendField("phoneNumber")).toBe("phone");
    expect(fieldForBackendField("accountSid")).toBe("sid");
    expect(fieldForBackendField("authToken")).toBe("token");
    expect(fieldForBackendField(undefined)).toBeUndefined();
    expect(fieldForBackendField("whatever")).toBeUndefined();
  });

  it("shows credential failures message-only, never red (backend hides which half is wrong)", () => {
    expect(fieldForBackendField("authToken", "invalid_credentials")).toBeUndefined();
    expect(fieldForBackendField("authToken", "account_suspended")).toBeUndefined();
    expect(fieldForBackendField("authToken", "twilio_unreachable")).toBeUndefined();
    expect(fieldForBackendField("authToken", "twilio_error")).toBeUndefined();
  });
});

describe("use_single_add mapping", () => {
  it("maps to human text", () => {
    const text = messageForBackendError(
      "use_single_add",
      "Add one number with its Account SID and Auth Token",
    );
    expect(text).toContain("one number");
  });
});
