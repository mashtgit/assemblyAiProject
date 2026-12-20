// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { crmApi } from "../../api";
import type { Business, BusinessConfig } from "../../types";
import ParamsTab from "./ParamsTab";

vi.mock("../../api", () => ({
  crmApi: { updateConfig: vi.fn(), listAppointments: vi.fn() },
}));

const mocked = crmApi as unknown as {
  updateConfig: ReturnType<typeof vi.fn>;
  listAppointments: ReturnType<typeof vi.fn>;
};

const config: BusinessConfig = {
  timezone: "Europe/Kyiv",
  statuses: [{ key: "booked", label: "Booked", kind: "active" }],
  schedule: {
    daysOff: ["sun"],
    hours: { openTime: "09:00", closeTime: "18:00" },
    dayOverrides: { sat: { openTime: "10:00", closeTime: "15:00" } },
    closedDates: [],
  },
};

const business: Business = {
  id: "b1",
  name: "Alpha Spa",
  industry: "beauty_salon",
  config,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function renderTab() {
  const onUpdated = vi.fn();
  render(<ParamsTab business={business} onUpdated={onUpdated} />);
  return { onUpdated };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ParamsTab working hours", () => {
  it("renders seven day-off chips and saves a clicked day into daysOff", async () => {
    mocked.updateConfig.mockResolvedValue({ business });
    renderTab();

    const sunday = screen.getByRole("button", { name: "Sunday" });
    expect(sunday.getAttribute("aria-pressed")).toBe("true"); // template default day off
    const wednesday = screen.getByRole("button", { name: "Wednesday" });
    expect(wednesday.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(wednesday);
    expect(wednesday.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
    await waitFor(() => expect(mocked.updateConfig).toHaveBeenCalled());
    const saved = mocked.updateConfig.mock.calls[0][1] as BusinessConfig;
    expect(saved.schedule.daysOff).toEqual(expect.arrayContaining(["sun", "wed"]));
  });

  it("offers 15-minute steps in the shared hours selects", () => {
    renderTab();
    const open = screen.getByLabelText("Opening time") as HTMLSelectElement;
    const values = Array.from(open.options).map((option) => option.value);
    expect(values).toContain("09:00");
    expect(values).toContain("09:15");
    expect(values).toContain("09:30");
    const close = screen.getByLabelText("Closing time") as HTMLSelectElement;
    expect(close.value).toBe("18:00");
  });

  it("renders the timezone as a searchable datalist input", () => {
    renderTab();
    const input = screen.getByLabelText("Timezone") as HTMLInputElement;
    expect(input.value).toBe("Europe/Kyiv");
    expect(input.getAttribute("list")).toBe("business-timezone-list");
    const list = document.getElementById("business-timezone-list");
    expect(list?.querySelectorAll("option").length ?? 0).toBeGreaterThan(0);
  });

  // Next month's days, so they are never filtered out as past dates.
  function nextMonthDay(day: number): string {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth() + 1, day);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  it("marks specific numbers in the calendar as closed with no range inputs", () => {
    renderTab();
    expect(screen.queryByLabelText(/Closed from|Closed to/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    const day = nextMonthDay(15);
    const button = screen.getByRole("button", { name: day });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText(`Remove closed date ${day}`)).toBeTruthy();
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByLabelText(`Remove closed date ${day}`)).toBeNull();
  });

  it("can select several numbers at once and saves all of them", async () => {
    mocked.updateConfig.mockResolvedValue({ business });
    mocked.listAppointments.mockResolvedValue({ appointments: [] });
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    const days = [nextMonthDay(10), nextMonthDay(15), nextMonthDay(20)];
    for (const day of days) fireEvent.click(screen.getByRole("button", { name: day }));
    for (const day of days) {
      expect(screen.getByRole("button", { name: day }).getAttribute("aria-pressed")).toBe("true");
    }
    fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
    await waitFor(() => expect(mocked.updateConfig).toHaveBeenCalled());
    const saved = mocked.updateConfig.mock.calls[0][1] as BusinessConfig;
    expect(saved.schedule.closedDates.map((entry) => entry.date).sort()).toEqual([...days].sort());
  });

  // jsdom + the full IANA datalist makes DOM queries slow under parallel load.
  it("warns about existing appointments on a new closed date before saving", { timeout: 15000 }, async () => {
    mocked.updateConfig.mockResolvedValue({ business });
    mocked.listAppointments.mockResolvedValue({
      appointments: [{ id: "a1" }, { id: "a2" }, { id: "a3" }],
    });
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    const day = nextMonthDay(15);
    fireEvent.click(screen.getByRole("button", { name: day }));

    fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
    expect(await screen.findByText("3 appointments on these dates")).toBeTruthy();
    expect(mocked.updateConfig).not.toHaveBeenCalled();
    expect(mocked.listAppointments).toHaveBeenCalledWith("b1", { from: day, to: day });

    // Confirming the warning saves without further prompts.
    fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
    await waitFor(() => expect(mocked.updateConfig).toHaveBeenCalled());
  });

  it("shows a display-shift warning when the timezone changes", () => {
    renderTab();
    fireEvent.change(screen.getByLabelText("Timezone"), { target: { value: "America/New_York" } });
    expect(screen.getByText(/existing appointments keep their stored UTC times/i)).toBeTruthy();
  });
});

describe("ParamsTab industry validation", () => {
  it("blocks saving an auto config with duplicate makes and does not call updateConfig", async () => {
    const autoBusiness: Business = {
      ...business,
      industry: "auto_service",
      config: { ...config, makes: ["Toyota", "toyota"] } as BusinessConfig & { makes?: string[] },
    };
    mocked.updateConfig.mockResolvedValue({ business: autoBusiness });
    render(<ParamsTab business={autoBusiness} onUpdated={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
    expect(await screen.findByText(/makes:/i)).toBeTruthy();
    expect(mocked.updateConfig).not.toHaveBeenCalled();
  });
});
