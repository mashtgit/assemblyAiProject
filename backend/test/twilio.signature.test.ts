import { describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { computeTwilioSignature, signaturesEqual } from "../src/twilio/signature.js";

function referenceSign(url: string, params: Record<string, string>, authToken: string): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return crypto.createHmac("sha1", authToken).update(data).digest("base64");
}

describe("computeTwilioSignature", () => {
  it("matches Twilio HMAC-SHA1 reference (url + sorted params)", () => {
    const url = "https://example.com/twilio/voice";
    const params = { CallSid: "CA123", From: "+14143386255", To: "+15551234567" };
    expect(computeTwilioSignature(url, params, "testtoken")).toBe(referenceSign(url, params, "testtoken"));
  });

  it("is order-independent (params sorted)", () => {
    const url = "https://example.com/twilio/status";
    const a = { B: "2", A: "1" };
    const b = { A: "1", B: "2" };
    expect(computeTwilioSignature(url, a, "tok")).toBe(computeTwilioSignature(url, b, "tok"));
  });

  it("differs for different tokens", () => {
    const url = "https://example.com/twilio/voice";
    expect(computeTwilioSignature(url, { A: "1" }, "tok1")).not.toBe(
      computeTwilioSignature(url, { A: "1" }, "tok2"),
    );
  });
});

describe("signaturesEqual", () => {
  it("accepts equal signatures", () => {
    expect(signaturesEqual("abc==", "abc==")).toBe(true);
  });
  it("rejects forged signature", () => {
    expect(signaturesEqual("abc==", "abd==")).toBe(false);
  });
  it("rejects different length", () => {
    expect(signaturesEqual("abc", "abcd")).toBe(false);
  });
});

describe("verifyTwilioFormWebhook", () => {
  it("accepts a correctly signed form webhook", async () => {
    const { verifyTwilioFormWebhook } = await import("../src/twilio/signature.js");
    const url = "https://example.com/twilio/voice";
    const params = { AccountSid: "AC123", CallSid: "CA123" };
    const token = "token123";
    const signature = computeTwilioSignature(url, params, token);
    const res = await verifyTwilioFormWebhook({
      fullUrl: url,
      params,
      signature,
      accountSid: "AC123",
      lookupAuthToken: async () => token,
    });
    expect(res).toEqual({ ok: true });
  });
  it("rejects forged signature", async () => {
    const { verifyTwilioFormWebhook } = await import("../src/twilio/signature.js");
    const res = await verifyTwilioFormWebhook({
      fullUrl: "https://example.com/twilio/voice",
      params: { AccountSid: "AC123" },
      signature: "forged==",
      accountSid: "AC123",
      lookupAuthToken: async () => "real-token",
    });
    expect(res.ok).toBe(false);
  });
  it("rejects unknown account", async () => {
    const { verifyTwilioFormWebhook } = await import("../src/twilio/signature.js");
    const res = await verifyTwilioFormWebhook({
      fullUrl: "https://example.com/twilio/voice",
      params: {},
      signature: "x",
      accountSid: "ACUNKNOWN",
      lookupAuthToken: async () => null,
    });
    expect(res).toEqual({ ok: false, reason: "unknown_account" });
  });
});
