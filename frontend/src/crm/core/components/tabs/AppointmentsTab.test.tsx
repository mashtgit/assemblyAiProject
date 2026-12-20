// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crmApi } from "../../api";
import { dayKey, formatSlotLabel } from "../../time";
import type { Appointment, Business, BusinessConfig, Slot } from "../../types";
import AppointmentsTab from "./AppointmentsTab";

vi.mock("../../api", () => ({
  crmApi: {
    listContacts: vi.fn(),
    listEmployees: vi.fn(),
    listServices: vi.fn(),
    listModules: vi.fn(),
    listVehicles: vi.fn(),
    listAppointments: vi.fn(),
    listSlots: vi.fn(),
    createAppointment: vi.fn(),
    updateAppointment: vi.fn(),
    deleteAppointment: vi.fn(),
  },
}));

const mocked = crmApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

const TZ = "Europe/Kyiv";
const today = dayKey(new Date().toISOString(), TZ);
// Future slots: past ones are filtered out by the live clock.
const futureBase = Date.now() + 2 * 86_400_000;
const slot1: Slot = {
  startsAt: new Date(futureBase).toISOString(),
  endsAt: new Date(futureBase + 3_600_000).toISOString(),
};
const slot2: Slot = {
  startsAt: new Date(futureBase + 7_200_000).toISOString(),
  endsAt: new Date(futureBase + 10_800_000).toISOString(),
};
const slotLabel = (slot: Slot) =>
  `${formatSlotLabel(slot.startsAt, TZ)}–${formatSlotLabel(slot.endsAt, TZ)}`;

function makeConfig(schedule: Partial<BusinessConfig["schedule"]> = {}): BusinessConfig {
  return {
    timezone: TZ,
    statuses: [
      { key: "booked", label: "Booked", kind: "active" },
      { key: "done", label: "Done", kind: "completed" },
      { key: "cancelled", label: "Cancelled", kind: "cancelled" },
    ],
    schedule: {
      daysOff: [],
      hours: { openTime: "09:00", closeTime: "18:00" },
      dayOverrides: {},
      closedDates: [],
      ...schedule,
    },
  };
}

function makeBusiness(config = makeConfig()): Business {
  return {
    id: "b1",
    name: "Alpha Spa",
    industry: "beauty_salon",
    config,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function renderTab(config?: BusinessConfig) {
  return render(<AppointmentsTab business={makeBusiness(config)} />);
}

beforeEach(() => {
  for (const fn of Object.values(mocked)) fn.mockReset();
  mocked.listContacts.mockResolvedValue({
    contacts: [{ id: "c1", businessId: "b1", name: "Dana", phone: "+1555", note: null, createdAt: "", updatedAt: "" }],
  });
  mocked.listEmployees.mockResolvedValue({
    employees: [{
      id: "e1", businessId: "b1", name: "Anna", specialization: null,
      services: [{ serviceId: "s1" }], createdAt: "", updatedAt: "",
    }],
  });
  mocked.listServices.mockResolvedValue({
    services: [{ id: "s1", businessId: "b1", name: "Manicure", durationMinutes: 60, createdAt: "", updatedAt: "" }],
  });
  mocked.listModules.mockResolvedValue({
    modules: [{ key: "vehicles", label: "Vehicles", allowed: false, reason: "" }],
  });
  mocked.listVehicles.mockResolvedValue({ vehicles: [] });
  mocked.listAppointments.mockResolvedValue({ appointments: [] });
  mocked.listSlots.mockResolvedValue({ slots: [slot1, slot2] });
  mocked.createAppointment.mockResolvedValue({ appointment: appointmentFixture() });
  mocked.updateAppointment.mockResolvedValue({ appointment: appointmentFixture() });
  mocked.deleteAppointment.mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function appointmentFixture(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: "ap1", businessId: "b1", contactId: "c1", employeeId: "e1", serviceId: "s1",
    vehicleId: null, status: "booked", startsAt: slot1.startsAt, endsAt: slot1.endsAt,
    source: "manual", note: null, createdAt: "", updatedAt: "",
    ...overrides,
  };
}

function formRegion() {
  return screen.getByRole("region", { name: /new appointment|reschedule appointment/i });
}

async function waitForFormReady() {
  await waitFor(() => expect(screen.queryByText(/Loading contacts/)).toBeNull());
}

describe("AppointmentsTab slot picker", () => {
  it("has no manual start/end inputs or status choice and shows the business timezone", async () => {
    renderTab();
    const form = formRegion();
    expect(within(form).queryByLabelText("Appointment starts at")).toBeNull();
    expect(within(form).queryByLabelText("Appointment ends at")).toBeNull();
    expect(within(form).queryByLabelText("Free slots")).toBeNull();
    expect(within(form).queryByLabelText("Status")).toBeNull();
    await screen.findByRole("button", { name: slotLabel(slot1) });
    expect(screen.getByText(new RegExp(`Times shown in ${TZ}`))).toBeTruthy();
  });

  it("offers No service and has no vehicle field, add-vehicle button, or vehicle column", async () => {
    mocked.listAppointments.mockResolvedValue({ appointments: [appointmentFixture()] });
    renderTab();
    await waitForFormReady();
    const form = formRegion();
    expect(within(form).queryByLabelText("Vehicle")).toBeNull();
    expect(within(form).queryByRole("button", { name: "Add vehicle" })).toBeNull();
    expect(within(form).getByLabelText("Service").querySelector('option[value=""]')?.textContent)
      .toBe("No service (30 min)");
    await screen.findByLabelText("Status for Dana");
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).not.toContain("Vehicle");
  });

  it("disables a closed date and shows its note", () => {
    renderTab(makeConfig({ closedDates: [{ date: today, note: "Christmas" }] }));
    const day = screen.getByRole("button", { name: today }) as HTMLButtonElement;
    expect(day.disabled).toBe(true);
    expect(day.title).toBe("Christmas");
  });

  it("disables days off and past days", () => {
    const weekday = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(`${today}T00:00:00Z`).getUTCDay()];
    renderTab(makeConfig({ daysOff: [weekday as BusinessConfig["schedule"]["daysOff"][number]] }));
    const day = screen.getByRole("button", { name: today }) as HTMLButtonElement;
    expect(day.disabled).toBe(true);
    expect(day.title).toBe("Day off");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    const days = screen.getAllByRole("button", { name: /^\d{4}-\d{2}-\d{2}$/ }) as HTMLButtonElement[];
    expect(days.length).toBeGreaterThan(27);
    expect(days.every((button) => button.disabled)).toBe(true);
    expect(days.some((button) => button.title === "Past day")).toBe(true);
  });

  it("fetches business-hours slots without an employee and warns conflicts are not checked", async () => {
    renderTab();
    await screen.findByRole("button", { name: slotLabel(slot1) });
    expect(mocked.listSlots).toHaveBeenCalledWith("b1", today, undefined, undefined);
    expect(screen.getByText(/conflicts are not checked/i)).toBeTruthy();
  });

  it("creates the appointment from the chosen slot without sending endsAt", async () => {
    renderTab();
    await waitForFormReady();
    const form = formRegion();
    fireEvent.change(within(form).getByLabelText("Contact"), { target: { value: "c1" } });
    fireEvent.change(within(form).getByLabelText("Service"), { target: { value: "s1" } });
    fireEvent.change(within(form).getByLabelText("Employee"), { target: { value: "e1" } });
    await screen.findByRole("button", { name: slotLabel(slot2) });
    expect(mocked.listSlots).toHaveBeenLastCalledWith("b1", today, "e1", "s1");

    fireEvent.click(screen.getByRole("button", { name: slotLabel(slot2) }));
    fireEvent.click(screen.getByRole("button", { name: "Create appointment" }));
    await waitFor(() => expect(mocked.createAppointment).toHaveBeenCalled());
    const payload = mocked.createAppointment.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({
      contactId: "c1",
      employeeId: "e1",
      serviceId: "s1",
      status: "booked",
      startsAt: slot2.startsAt,
    });
    expect(payload).not.toHaveProperty("endsAt");
    expect(payload).not.toHaveProperty("vehicleId");
  });

  it("shows a friendly message on slot_taken and refreshes the slots", async () => {
    renderTab();
    await waitForFormReady();
    fireEvent.change(within(formRegion()).getByLabelText("Contact"), { target: { value: "c1" } });
    await screen.findByRole("button", { name: slotLabel(slot1) });
    fireEvent.click(screen.getByRole("button", { name: slotLabel(slot1) }));
    mocked.createAppointment.mockRejectedValue(Object.assign(new Error("HTTP 409: slot taken"), {
      code: "slot_taken", httpStatus: 409,
    }));
    const callsBefore = mocked.listSlots.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Create appointment" }));
    expect(await screen.findByText(/already taken/i)).toBeTruthy();
    await waitFor(() => expect(mocked.listSlots.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it("asks for confirmation before closing a booking and respects cancel", async () => {
    mocked.listAppointments.mockResolvedValue({ appointments: [appointmentFixture()] });
    const confirmMock = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmMock);
    renderTab();

    const select = await screen.findByLabelText("Status for Dana");
    fireEvent.change(select, { target: { value: "cancelled" } });
    expect(confirmMock).toHaveBeenCalled();
    expect(mocked.updateAppointment).not.toHaveBeenCalled();
    expect((select as HTMLSelectElement).value).toBe("booked");

    confirmMock.mockReturnValue(true);
    fireEvent.change(select, { target: { value: "cancelled" } });
    await waitFor(() =>
      expect(mocked.updateAppointment).toHaveBeenCalledWith("b1", "ap1", { status: "cancelled" }),
    );
  });

  it("hides slots that already started in real time", async () => {
    const now = Date.now();
    const past: Slot = {
      startsAt: new Date(now - 3_600_000).toISOString(),
      endsAt: new Date(now - 1_800_000).toISOString(),
    };
    const future: Slot = {
      startsAt: new Date(now + 3_600_000).toISOString(),
      endsAt: new Date(now + 7_200_000).toISOString(),
    };
    mocked.listSlots.mockResolvedValue({ slots: [past, future] });
    renderTab();
    expect(await screen.findByRole("button", { name: slotLabel(future) })).toBeTruthy();
    expect(screen.queryByRole("button", { name: slotLabel(past) })).toBeNull();
  });

  it("disables Done for a future appointment until it starts", async () => {
    const futureStart = new Date(Date.now() + 2 * 86_400_000).toISOString();
    mocked.listAppointments.mockResolvedValue({
      appointments: [appointmentFixture({
        startsAt: futureStart,
        endsAt: new Date(Date.parse(futureStart) + 3_600_000).toISOString(),
      })],
    });
    renderTab();
    const select = await screen.findByLabelText("Status for Dana");
    const done = select.querySelector('option[value="done"]') as HTMLOptionElement;
    const cancelled = select.querySelector('option[value="cancelled"]') as HTMLOptionElement;
    expect(done.disabled).toBe(true);
    expect(cancelled.disabled).toBe(false);
  });

  it("says a future cancellation can be reopened instead of calling it final", async () => {
    const futureStart = new Date(Date.now() + 2 * 86_400_000).toISOString();
    mocked.listAppointments.mockResolvedValue({
      appointments: [appointmentFixture({
        startsAt: futureStart,
        endsAt: new Date(Date.parse(futureStart) + 3_600_000).toISOString(),
      })],
    });
    const confirmMock = vi.fn(() => false);
    vi.stubGlobal("confirm", confirmMock);
    renderTab();
    fireEvent.change(await screen.findByLabelText("Status for Dana"), { target: { value: "cancelled" } });
    expect(confirmMock).toHaveBeenCalledWith(expect.stringMatching(/reopen it until the appointment starts/i));
  });

  it("reopens a cancellation made before the slot time", async () => {
    const futureStart = new Date(Date.now() + 2 * 86_400_000).toISOString();
    mocked.listAppointments.mockResolvedValue({
      appointments: [appointmentFixture({
        status: "cancelled",
        startsAt: futureStart,
        endsAt: new Date(Date.parse(futureStart) + 3_600_000).toISOString(),
      })],
    });
    mocked.updateAppointment.mockResolvedValue({ appointment: appointmentFixture() });
    renderTab();

    fireEvent.click(await screen.findByRole("button", { name: "Reopen appointment for Dana" }));
    await waitFor(() =>
      expect(mocked.updateAppointment).toHaveBeenCalledWith("b1", "ap1", { status: "booked" }),
    );
  });

  it("flags a past active appointment as awaiting outcome", async () => {
    const pastStart = new Date(Date.now() - 2 * 86_400_000).toISOString();
    mocked.listAppointments.mockResolvedValue({
      appointments: [appointmentFixture({
        startsAt: pastStart,
        endsAt: new Date(Date.parse(pastStart) + 3_600_000).toISOString(),
      })],
    });
    renderTab();
    expect(await screen.findByText("Awaiting outcome")).toBeTruthy();
  });

  it("shows a friendly message when a status change is not allowed", async () => {
    mocked.listAppointments.mockResolvedValue({
      appointments: [appointmentFixture({ status: "done" })],
    });
    mocked.updateAppointment.mockRejectedValue(Object.assign(new Error("HTTP 400: status transition not allowed"), {
      code: "status_transition_not_allowed", httpStatus: 400,
    }));
    vi.stubGlobal("confirm", vi.fn(() => true));
    renderTab();

    fireEvent.change(await screen.findByLabelText("Status for Dana"), { target: { value: "cancelled" } });
    expect(await screen.findByText(/cannot change to that status/i)).toBeTruthy();
  });

  it("reschedules an appointment through the same slot picker", async () => {
    mocked.listAppointments.mockResolvedValue({ appointments: [appointmentFixture()] });
    renderTab();

    fireEvent.click(await screen.findByRole("button", { name: "Move appointment for Dana" }));
    expect(screen.getByRole("heading", { name: "Reschedule appointment" })).toBeTruthy();
    await waitForFormReady();
    await screen.findByRole("button", { name: slotLabel(slot2) });
    fireEvent.click(screen.getByRole("button", { name: slotLabel(slot2) }));
    fireEvent.click(screen.getByRole("button", { name: "Move appointment" }));
    await waitFor(() => expect(mocked.updateAppointment).toHaveBeenCalled());
    expect(mocked.updateAppointment).toHaveBeenCalledWith("b1", "ap1", { startsAt: slot2.startsAt });
    expect(mocked.createAppointment).not.toHaveBeenCalled();
  });
});
