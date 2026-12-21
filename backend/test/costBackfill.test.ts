import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { shouldBackfillCost } from "../src/routes/twilioMedia.routes.js";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    call: { findUnique: vi.fn(), update: vi.fn() },
    twilioAccount: { findFirst: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
// resolveCredsForCall must return creds so run() reaches fetchCallPrice;
// without it, creds is null and fetch is never invoked (wrong failure mode).
vi.mock("../src/twilio/resolveCreds.js", () => ({
  resolveCredsForCall: vi.fn().mockResolvedValue({ accountSid: "AC123", authToken: "token" }),
}));

describe("shouldBackfillCost", () => {
  const NOW = Date.now();
  const old = new Date(NOW - 10 * 60_000);
  const fresh = new Date(NOW - 60_000);

  it("fires for terminal calls without cost older than 5 min", () => {
    expect(
      shouldBackfillCost(
        { status: "completed", cost: null, updatedAt: old, twilioCallSid: "CA1" },
        NOW,
      ),
    ).toBe(true);
    expect(
      shouldBackfillCost(
        { status: "COMPLETED", cost: null, updatedAt: old, twilioCallSid: "CA1" },
        NOW,
      ),
    ).toBe(true);
  });

  it("skips fresh, priced, non-terminal, or sid-less rows", () => {
    // fresh (normal path may still deliver)
    expect(
      shouldBackfillCost(
        { status: "completed", cost: null, updatedAt: fresh, twilioCallSid: "CA1" },
        NOW,
      ),
    ).toBe(false);
    // already priced
    expect(
      shouldBackfillCost(
        { status: "completed", cost: "0.02", updatedAt: old, twilioCallSid: "CA1" },
        NOW,
      ),
    ).toBe(false);
    // not terminal
    expect(
      shouldBackfillCost(
        { status: "in-progress", cost: null, updatedAt: old, twilioCallSid: "CA1" },
        NOW,
      ),
    ).toBe(false);
    // nothing to bill against
    expect(
      shouldBackfillCost(
        { status: "completed", cost: null, updatedAt: old, twilioCallSid: null },
        NOW,
      ),
    ).toBe(false);
  });
});

describe("backfillCallCost in-flight dedupe", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(() => new Promise(() => { /* never resolves */ }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    mockPrisma.call.findUnique.mockResolvedValue({ id: "call1", phoneNumberId: null, userId: "u1" });
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  it("dedupes concurrent attempt-0 backfills of the same call — fetchCallPrice exactly once", async () => {
    const { backfillCallCost } = await import("../src/twilio/callBackfill.ts");
    const config = {} as Parameters<typeof backfillCallCost>[3];
    const log = { warn: vi.fn() };

    backfillCallCost("call1", "CA1", 0, config, log);
    backfillCallCost("call1", "CA1", 0, config, log);

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
