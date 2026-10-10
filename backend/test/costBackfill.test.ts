import { describe, expect, it } from "vitest";
import { shouldBackfillCost } from "../src/routes/twilioMedia.routes.js";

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
