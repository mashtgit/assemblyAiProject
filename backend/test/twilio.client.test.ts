import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCallPrice, fetchCallerName } from "../src/twilio/client.js";

const SID = "AC" + "a".repeat(32);
const TOKEN = "0".repeat(32);
const CALL_SID = "CA" + "b".repeat(32);

describe("fetchCallPrice", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("GETs the Call resource and returns price fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ price: "-0.03000", price_unit: "USD", duration: "15" }),
      { status: 200 },
    ));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    const out = await fetchCallPrice(cfg, SID, TOKEN, CALL_SID);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls/${CALL_SID}.json`,
    );
    expect(out).toEqual({ price: "-0.03000", priceUnit: "USD", duration: "15" });
  });

  it("returns null price when Twilio has none yet", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ price: null, price_unit: null, duration: "0" }),
      { status: 200 },
    )) as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    const out = await fetchCallPrice(cfg, SID, TOKEN, CALL_SID);
    expect(out.price).toBeNull();
  });

  it("throws TwilioApiError with status on 401", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ code: 20003, message: "Authenticate" }),
      { status: 401 },
    )) as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    await expect(fetchCallPrice(cfg, SID, TOKEN, CALL_SID))
      .rejects.toMatchObject({ status: 401 });
  });
});

describe("fetchCallerName", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("GETs Lookup v2 with Fields=caller_name and returns the nested name", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ caller_name: { caller_name: "Sergio Suarez", caller_type: "CONSUMER", error_code: null } }),
      { status: 200 },
    ));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const out = await fetchCallerName({} as never, SID, TOKEN, "+14159929960");
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://lookups.twilio.com/v2/PhoneNumbers/%2B14159929960?Fields=caller_name",
    );
    expect(out).toBe("Sergio Suarez");
  });

  it("returns null when caller_name block is null", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ caller_name: null }),
      { status: 200 },
    )) as unknown as typeof fetch;
    const out = await fetchCallerName({} as never, SID, TOKEN, "+442071234567");
    expect(out).toBeNull();
  });
});
