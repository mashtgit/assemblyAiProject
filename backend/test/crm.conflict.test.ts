import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findConflict } from "../src/crm/core/services/conflict.js";

const startsAt = new Date("2027-01-15T10:00:00.000Z");
const endsAt = new Date("2027-01-15T11:00:00.000Z");

const baseInput = {
  businessId: "b1",
  employeeId: "e1",
  startsAt,
  endsAt,
};

function makeClient(overrides: Record<string, unknown> = {}) {
  return {
    business: {
      findUnique: vi.fn(),
    },
    appointment: {
      count: vi.fn(),
    },
    ...overrides,
  } as never;
}

describe("findConflict", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns true on overlap when business config has statuses", async () => {
    const client = makeClient();
    vi.mocked(client.business.findUnique).mockResolvedValue({
      id: "b1",
      config: {
        statuses: [{ key: "booked", label: "Booked", kind: "active", isFinal: false, sortOrder: 1 }],
      },
    });
    vi.mocked(client.appointment.count).mockResolvedValue(1);

    const result = await findConflict({ ...baseInput }, client);

    expect(result).toBe(true);
    expect(client.business.findUnique).toHaveBeenCalledWith({
      where: { id: "b1" },
      select: { config: true },
    });
    expect(client.appointment.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["booked"] },
        }),
      }),
    );
  });

  it("queries count with status: { in: [] } when business or config is invalid", async () => {
    const client = makeClient();
    vi.mocked(client.business.findUnique).mockResolvedValue(null);
    vi.mocked(client.appointment.count).mockResolvedValue(0);

    const result = await findConflict({ ...baseInput }, client);

    expect(result).toBe(false);
    expect(client.appointment.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: [] },
        }),
      }),
    );
  });
});
