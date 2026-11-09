import { describe, expect, it } from "vitest";
import { messageForBackendError } from "../lib/validators";
import {
  canAddNumber,
  fieldForBackendField,
  findConnectedNumber,
  toastForAddResult,
} from "./NumberConnect";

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

describe("existing number lookup", () => {
  it("reuses only connected rows; draft and new numbers go through the API", () => {
    const rows = [
      { id: "pn1", phoneNumber: "+14143386255", twilioSid: "PN1" },
      { id: "pn2", phoneNumber: "+14143386256", twilioSid: null },
    ];
    expect(findConnectedNumber(rows, "+14143386255")?.id).toBe("pn1");
    expect(findConnectedNumber(rows, "+14143386256")).toBeUndefined();
    expect(findConnectedNumber(rows, "+14143386257")).toBeUndefined();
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
