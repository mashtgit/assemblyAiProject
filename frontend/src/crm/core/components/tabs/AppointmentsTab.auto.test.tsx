// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crmApi } from "../../api";
import { autoService } from "../../../templates/auto-service";
import { autoServiceApi } from "../../../templates/auto-service/api";
import { formatSlotLabel } from "../../time";
import type { Business, BusinessConfig, Slot } from "../../types";
import type { AutoServiceAppointment } from "../../../templates/auto-service/types";
import AppointmentsTab from "./AppointmentsTab";

vi.mock("../../api", () => ({
  crmApi: {
    listContacts: vi.fn(),
    listEmployees: vi.fn(),
    listServices: vi.fn(),
    listModules: vi.fn(),
    listAppointments: vi.fn(),
    listSlots: vi.fn(),
    createAppointment: vi.fn(),
    updateAppointment: vi.fn(),
    deleteAppointment: vi.fn(),
  },
}));

vi.mock("../../../templates/auto-service/api", () => ({
  autoServiceApi: {
    listVehicles: vi.fn(),
    createVehicle: vi.fn(),
    updateVehicle: vi.fn(),
    deleteVehicle: vi.fn(),
    listRepairOrders: vi.fn(),
    createRepairOrder: vi.fn(),
    updateRepairOrder: vi.fn(),
    deleteRepairOrder: vi.fn(),
  },
}));

const mocked = crmApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const mockedAuto = autoServiceApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

const TZ = "Europe/Kyiv";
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

const toyota = { id: "v1", businessId: "b1", contactId: "c1", make: "Toyota", model: "Corolla", fuel: "Gasoline", plate: null, createdAt: "", updatedAt: "" };
const lada = { id: "v2", businessId: "b1", contactId: "c1", make: "Lada", model: "Granta", fuel: "Gasoline", plate: null, createdAt: "", updatedAt: "" };

function makeConfig(makes?: string[], fuelTypes?: string[]): BusinessConfig {
  return {
    timezone: TZ,
    statuses: [
      { key: "booked", label: "Booked", kind: "active" },
      { key: "done", label: "Done", kind: "completed" },
      { key: "cancelled", label: "Cancelled", kind: "cancelled" },
    ],
    schedule: { daysOff: [], hours: { openTime: "09:00", closeTime: "18:00" }, dayOverrides: {}, closedDates: [] },
    ...(makes ? { makes } : {}),
    ...(fuelTypes ? { fuelTypes } : {}),
  };
}

function makeBusiness(overrides: Partial<Business> = {}): Business {
  return {
    id: "b1",
    name: "Alpha Auto",
    industry: "auto_service",
    config: makeConfig(["Toyota"], ["Gasoline"]),
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderTab(business = makeBusiness()) {
  return render(<AppointmentsTab business={business} />);
}

function appointmentFixture(overrides: Partial<AutoServiceAppointment> = {}): AutoServiceAppointment {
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

beforeEach(() => {
  for (const fn of Object.values(mocked)) fn.mockReset();
  for (const fn of Object.values(mockedAuto)) fn.mockReset();
  mocked.listContacts.mockResolvedValue({
    contacts: [{ id: "c1", businessId: "b1", name: "Dana", phone: "+1555", note: null, createdAt: "", updatedAt: "" }],
  });
  mocked.listEmployees.mockResolvedValue({ employees: [] });
  mocked.listServices.mockResolvedValue({
    services: [{ id: "s1", businessId: "b1", name: "Oil change", durationMinutes: 60, createdAt: "", updatedAt: "" }],
  });
  mocked.listModules.mockResolvedValue({
    modules: [{ key: "vehicles", label: "Vehicles", allowed: true, reason: "" }],
  });
  mocked.listAppointments.mockResolvedValue({ appointments: [] });
  mocked.listSlots.mockResolvedValue({ slots: [slot1, slot2] });
  mocked.createAppointment.mockResolvedValue({ appointment: appointmentFixture() });
  mocked.updateAppointment.mockResolvedValue({ appointment: appointmentFixture() });
  mocked.deleteAppointment.mockResolvedValue({ ok: true });
  mockedAuto.listVehicles.mockResolvedValue({ vehicles: [toyota, lada] });
  mockedAuto.createVehicle.mockResolvedValue({
    vehicle: { id: "v3", businessId: "b1", contactId: "c1", make: "Toyota", model: "Corolla", fuel: "Gasoline", plate: null, createdAt: "", updatedAt: "" },
  });
});

afterEach(() => {
  cleanup();
});

describe("AppointmentsTab auto-service extension", () => {
  it("lists only serviceable vehicles, adds an inline vehicle, and creates with vehicleId", async () => {
    renderTab();
    await waitForFormReady();
    const form = formRegion();
    fireEvent.change(within(form).getByLabelText("Contact"), { target: { value: "c1" } });

    const vehicleSelect = await screen.findByLabelText("Vehicle") as HTMLSelectElement;
    await waitFor(() => expect(Array.from(vehicleSelect.options).map((o) => o.textContent)).toContain("Toyota Corolla"));
    const options = Array.from(vehicleSelect.options).map((o) => o.textContent);
    expect(options).toContain("Toyota Corolla");
    expect(options).not.toContain("Lada Granta");

    fireEvent.click(screen.getByRole("button", { name: "Add vehicle" }));
    fireEvent.change(screen.getByLabelText("Make"), { target: { value: "Toyota" } });
    fireEvent.change(screen.getByLabelText("Model"), { target: { value: "Corolla" } });
    fireEvent.change(screen.getByLabelText("Vehicle fuel type"), { target: { value: "Gasoline" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(mockedAuto.createVehicle).toHaveBeenCalledWith("b1", {
      contactId: "c1", make: "Toyota", model: "Corolla", fuel: "Gasoline", plate: null,
    }));
    await waitFor(() => expect((screen.getByLabelText("Vehicle") as HTMLSelectElement).value).toBe("v3"));

    fireEvent.change(within(form).getByLabelText("Service"), { target: { value: "s1" } });
    await screen.findByRole("button", { name: slotLabel(slot1) });
    fireEvent.click(screen.getByRole("button", { name: slotLabel(slot1) }));
    fireEvent.click(screen.getByRole("button", { name: "Create appointment" }));

    await waitFor(() => expect(mocked.createAppointment).toHaveBeenCalled());
    const payload = mocked.createAppointment.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.vehicleId).toBe("v3");
    expect(payload.serviceId).toBe("s1");
  });

  it("blocks submit without a vehicle or service and maps the serviceable error code", async () => {
    renderTab();
    await waitForFormReady();
    const form = formRegion();
    const formElement = form.querySelector("form")!;
    fireEvent.change(within(form).getByLabelText("Contact"), { target: { value: "c1" } });
    await screen.findByRole("button", { name: slotLabel(slot1) });
    fireEvent.click(screen.getByRole("button", { name: slotLabel(slot1) }));

    expect((screen.getByRole("button", { name: "Create appointment" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.submit(formElement);
    expect(await screen.findByText("Select a vehicle")).toBeTruthy();
    expect(mocked.createAppointment).not.toHaveBeenCalled();

    const vehicleSelect = await screen.findByLabelText("Vehicle") as HTMLSelectElement;
    await waitFor(() => expect(Array.from(vehicleSelect.options).map((o) => o.textContent)).toContain("Toyota Corolla"));
    fireEvent.change(vehicleSelect, { target: { value: "v1" } });
    fireEvent.submit(formElement);
    expect(await screen.findByText("Select a service")).toBeTruthy();
    expect(mocked.createAppointment).not.toHaveBeenCalled();

    fireEvent.change(within(form).getByLabelText("Service"), { target: { value: "s1" } });
    await screen.findByRole("button", { name: slotLabel(slot1) });
    fireEvent.click(screen.getByRole("button", { name: slotLabel(slot1) }));
    mocked.createAppointment.mockRejectedValue(Object.assign(new Error("HTTP 400: make not serviceable"), {
      code: "vehicle_make_not_serviceable",
    }));
    fireEvent.click(screen.getByRole("button", { name: "Create appointment" }));
    expect(await screen.findByText(/not serviced by the business/i)).toBeTruthy();
  });

  it("hides the vehicle field and column and stays disabled when the vehicles module is denied", async () => {
    mocked.listModules.mockResolvedValue({ modules: [{ key: "vehicles", label: "Vehicles", allowed: false, reason: "" }] });
    mocked.listAppointments.mockResolvedValue({ appointments: [appointmentFixture()] });
    renderTab();
    await waitForFormReady();
    const form = formRegion();
    expect(within(form).queryByLabelText("Vehicle")).toBeNull();

    fireEvent.change(within(form).getByLabelText("Contact"), { target: { value: "c1" } });
    fireEvent.change(within(form).getByLabelText("Service"), { target: { value: "s1" } });
    await screen.findByRole("button", { name: slotLabel(slot1) });
    fireEvent.click(screen.getByRole("button", { name: slotLabel(slot1) }));

    expect((screen.getByRole("button", { name: "Create appointment" }) as HTMLButtonElement).disabled).toBe(true);

    await screen.findByLabelText("Status for Dana");
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).not.toContain("Vehicle");
    expect(mockedAuto.listVehicles).not.toHaveBeenCalled();
  });

  it("shows the vehicle column when allowed and reschedules with only the new time", async () => {
    mocked.listAppointments.mockResolvedValue({ appointments: [appointmentFixture({ vehicleId: "v1" })] });
    renderTab();
    await waitForFormReady();
    await screen.findByLabelText("Status for Dana");
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toContain("Vehicle");
    expect(await screen.findByText("Toyota Corolla")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Move appointment for Dana" }));
    expect(screen.getByRole("heading", { name: "Reschedule appointment" })).toBeTruthy();
    await waitForFormReady();

    const validateSubmitSpy = vi.spyOn(autoService.appointments!, "validateSubmit");

    const vehicleSelect = await screen.findByLabelText("Vehicle") as HTMLSelectElement;
    expect(vehicleSelect.value).toBe("v1");

    await screen.findByRole("button", { name: slotLabel(slot2) });
    fireEvent.click(screen.getByRole("button", { name: slotLabel(slot2) }));
    fireEvent.click(screen.getByRole("button", { name: "Move appointment" }));

    await waitFor(() => expect(mocked.updateAppointment).toHaveBeenCalled());
    expect(validateSubmitSpy).toHaveBeenCalledWith(expect.objectContaining({ mode: "move" }));
    expect(mocked.updateAppointment).toHaveBeenCalledWith("b1", "ap1", { startsAt: slot2.startsAt });
    expect(mocked.createAppointment).not.toHaveBeenCalled();
  });
});
