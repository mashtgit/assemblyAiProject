import { describe, expect, it } from "vitest";
import { groupByDay, summarize } from "./journal";
import type { JournalEvent } from "./types";

function event(overrides: Partial<JournalEvent>): JournalEvent {
  return {
    id: "event-1",
    type: "appointment",
    at: "2026-01-15T12:00:00.000Z",
    title: "Event",
    subtitle: null,
    ...overrides,
  };
}

describe("groupByDay", () => {
  it("groups events by the business timezone across a UTC day boundary", () => {
    const late = event({ id: "late", at: "2026-01-15T23:30:00.000Z" });
    const early = event({ id: "early", at: "2026-01-15T20:30:00.000Z" });

    expect(groupByDay([late, early], "Europe/Kyiv")).toEqual([
      { day: "2026-01-16", events: [late] },
      { day: "2026-01-15", events: [early] },
    ]);
  });

  it("keeps events from the same local day in one group", () => {
    const beforeDst = event({ id: "before", at: "2026-03-29T00:30:00.000Z" });
    const afterDst = event({ id: "after", at: "2026-03-29T01:30:00.000Z" });

    expect(groupByDay([afterDst, beforeDst], "Europe/Kyiv")).toEqual([
      { day: "2026-03-29", events: [afterDst, beforeDst] },
    ]);
  });
});

describe("summarize", () => {
  it("counts event types and default appointment status kinds", () => {
    const events = [
      event({ id: "call", type: "call", meta: { status: "done" } }),
      event({ id: "booked", meta: { status: "booked" } }),
      event({ id: "done", meta: { status: "done" } }),
      event({ id: "cancelled", meta: { status: "cancelled" } }),
    ];

    expect(summarize(events)).toEqual({
      calls: 1,
      appointments: 3,
      completed: 1,
      cancelled: 1,
    });
  });

  it("uses configured status kinds instead of custom status keys", () => {
    const events = [
      event({ id: "finished", meta: { status: "finished" } }),
      event({ id: "void", meta: { status: "void" } }),
      event({ id: "active-done-key", meta: { status: "done" } }),
    ];

    expect(summarize(events, {
      finished: "completed",
      void: "cancelled",
      done: "active",
    })).toEqual({
      calls: 0,
      appointments: 3,
      completed: 1,
      cancelled: 1,
    });
  });
});
