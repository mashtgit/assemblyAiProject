// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crmApi } from "../../api";
import { autoServiceApi } from "../../../templates/auto-service/api";
import type { Business, BusinessConfig, Contact } from "../../types";
import ContactsTab from "./ContactsTab";

vi.mock("../../api", () => ({
  crmApi: {
    listContacts: vi.fn(),
    listModules: vi.fn(),
    createContact: vi.fn(),
    updateContact: vi.fn(),
    deleteContact: vi.fn(),
  },
}));

vi.mock("../../../templates/auto-service/api", () => ({
  autoServiceApi: {
    listVehicles: vi.fn(),
    createVehicle: vi.fn(),
    updateVehicle: vi.fn(),
    deleteVehicle: vi.fn(),
  },
}));

const mocked = crmApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const mockedAuto = autoServiceApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

const contact: Contact = {
  id: "c1", businessId: "b1", name: "Dana Ford", firstName: "Dana", lastName: "Ford",
  phone: "+1555", note: null, createdAt: "", updatedAt: "",
};

function makeConfig(): BusinessConfig {
  return {
    timezone: "Europe/Kyiv",
    statuses: [{ key: "booked", label: "Booked", kind: "active" }],
    schedule: { daysOff: [], hours: { openTime: "09:00", closeTime: "18:00" }, dayOverrides: {}, closedDates: [] },
  };
}

function makeBusiness(industry: Business["industry"]): Business {
  return {
    id: "b1", name: "Alpha", industry, config: makeConfig(),
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function renderTab(industry: Business["industry"]) {
  return render(<ContactsTab business={makeBusiness(industry)} />);
}

beforeEach(() => {
  for (const fn of Object.values(mocked)) fn.mockReset();
  for (const fn of Object.values(mockedAuto)) fn.mockReset();
  mocked.listContacts.mockResolvedValue({ contacts: [contact] });
  mocked.listModules.mockResolvedValue({ modules: [{ key: "vehicles", label: "Vehicles", allowed: true, reason: "" }] });
  mockedAuto.listVehicles.mockResolvedValue({ vehicles: [] });
});

afterEach(() => cleanup());

describe("ContactsTab extension sections", () => {
  it("renders no Vehicles section for a beauty business", async () => {
    renderTab("beauty_salon");
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByRole("button", { name: "Save contact" });
    expect(screen.queryByRole("heading", { name: "Vehicles" })).toBeNull();
    expect(mockedAuto.listVehicles).not.toHaveBeenCalled();
  });

  it("renders the Vehicles section and loads that contact's vehicles when allowed", async () => {
    renderTab("auto_service");
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(await screen.findByRole("heading", { name: "Vehicles" })).toBeTruthy();
    await waitFor(() => expect(mockedAuto.listVehicles).toHaveBeenCalledWith("b1", "c1"));
  });

  it("hides the Vehicles section without loading vehicles when denied", async () => {
    mocked.listModules.mockResolvedValue({ modules: [{ key: "vehicles", label: "Vehicles", allowed: false, reason: "" }] });
    renderTab("auto_service");
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await screen.findByRole("button", { name: "Save contact" });
    expect(screen.queryByRole("heading", { name: "Vehicles" })).toBeNull();
    expect(mockedAuto.listVehicles).not.toHaveBeenCalled();
  });
});
