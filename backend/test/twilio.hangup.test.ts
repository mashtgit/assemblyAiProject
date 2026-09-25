import { afterEach, describe, expect, it, vi } from "vitest";
import { hangupTwilioCall } from "../src/twilio/client.js";

const SID = "AC" + "a".repeat(32);
const TOKEN = "0".repeat(32);
const CALL_SID = "CA" + "b".repeat(32);

describe("hangupTwilioCall", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("POSTs Status=completed to the Call resource", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ sid: CALL_SID, status: "completed" }),
      { status: 200 },
    ));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    await hangupTwilioCall(cfg, SID, TOKEN, CALL_SID);
    expect(fetchMock.mock.calls[0][0]).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls/${CALL_SID}.json`,
    );
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(String(init.body)).toContain("Status=completed");
  });

  it("treats 404 as already-ended success", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("not found", { status: 404 })) as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    await expect(hangupTwilioCall(cfg, SID, TOKEN, CALL_SID)).resolves.toBeUndefined();
  });
});
