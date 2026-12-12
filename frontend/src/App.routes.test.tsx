// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { ToastProvider } from "./components/ui";
import type { BusinessConfig } from "./crm/settings/types";
import type { Business } from "./crm/types";

const h = vi.hoisted(() => {
  const makeStore = () => {
    const fns: Record<string, ReturnType<typeof vi.fn>> = {};
    return {
      fns,
      proxy: new Proxy(
        {},
        {
          get: (_t, prop) => {
            if (typeof prop !== "string") return undefined;
            return (fns[prop] ??= vi.fn().mockResolvedValue({}));
          },
        },
      ),
    };
  };
  const crm = makeStore();
  const api = makeStore();
  return { crm: crm.fns, api: api.fns, crmProxy: crm.proxy, apiProxy: api.proxy };
});

vi.mock("./crm/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./crm/api")>();
  return { ...actual, crmApi: h.crmProxy as typeof actual.crmApi };
});

vi.mock("./lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/api")>();
  return { ...actual, api: h.apiProxy as typeof actual.api };
});

const config: BusinessConfig = {
  timezone: "Europe/Kyiv",
  statuses: [{ key: "booked", label: "Booked", kind: "active" }],
  workingHours: {
    mon: [{ start: "09:00", end: "18:00" }],
    tue: [{ start: "09:00", end: "18:00" }],
    wed: [{ start: "09:00", end: "18:00" }],
    thu: [{ start: "09:00", end: "18:00" }],
    fri: [{ start: "09:00", end: "18:00" }],
    sat: [],
    sun: [],
  },
};

const b1: Business = {
  id: "b1",
  name: "Alpha Spa",
  industry: "beauty_salon",
  config,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const b2: Business = {
  ...b1,
  id: "b2",
  name: "Beta Autos",
  industry: "auto_service",
  config: { ...config },
};

const contact = (id: string, name: string) => ({
  id,
  businessId: id.startsWith("c1") ? "b1" : "b2",
  name,
  phone: "+15550000000",
  note: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </MemoryRouter>,
  );
}

// vitest runs without globals, so RTL's automatic cleanup never registers.
afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  // Reach the fns through the proxies so lazily-created mocks exist.
  const api = h.apiProxy as unknown as Record<string, ReturnType<typeof vi.fn>>;
  const crm = h.crmProxy as unknown as Record<string, ReturnType<typeof vi.fn>>;
  api.me.mockResolvedValue({ user: { id: "u1", email: "owner@example.com" } });
  api.logout.mockResolvedValue(undefined);
  api.getAgents.mockResolvedValue({ agents: [] });
  crm.listBusinesses.mockResolvedValue({ businesses: [b1, b2] });
  crm.listBusinessAgents.mockResolvedValue({ agents: [], unassignedCount: 0 });
  crm.listTemplates.mockResolvedValue({ templates: [] });
  crm.createBusiness.mockResolvedValue({ business: b1 });
  crm.listModules.mockResolvedValue({
    modules: [
      { key: "contacts", label: "Contacts", allowed: true, reason: "allowed" },
      { key: "staff", label: "Staff", allowed: true, reason: "allowed" },
      { key: "appointments", label: "Appointments", allowed: false, reason: "not_in_plan" },
      { key: "journal", label: "Journal", allowed: true, reason: "allowed" },
    ],
  });
  crm.listContacts.mockImplementation(async (businessId: string) => ({
    contacts:
      businessId === "b1"
        ? [contact("c1", "Old Contact")]
        : [contact("c2", "New Contact")],
  }));
});

describe("legacy URLs", () => {
  it("redirects /dashboard/crm to /businesses", async () => {
    renderAt("/dashboard/crm");
    expect(await screen.findByRole("heading", { name: "My Businesses" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /create new crm/i }).getAttribute("href")).toBe(
      "/businesses/new",
    );
  });

  it("redirects /dashboard/crm/:businessId to the workspace", async () => {
    renderAt("/dashboard/crm/b1");
    expect(await screen.findByRole("heading", { name: "Alpha Spa" })).toBeTruthy();
  });
});

describe("deep links", () => {
  it("opens the contacts tab directly from a deep link (same as refresh)", async () => {
    renderAt("/businesses/b1/crm/contacts");
    expect(await screen.findByLabelText("Search contacts")).toBeTruthy();
    expect(await screen.findByText("Old Contact")).toBeTruthy();
    const active = screen.getByRole("link", { name: "Contacts" });
    expect(active.getAttribute("aria-current")).toBe("page");
  });

  it("shows a safe not-found for a business the user cannot access", async () => {
    renderAt("/businesses/ghost/crm");
    expect(await screen.findByText(/business not found/i)).toBeTruthy();
    expect(screen.queryByLabelText("Search contacts")).toBeNull();
  });
});

describe("business switching", () => {
  it("clears business-scoped state when switching business", async () => {
    renderAt("/businesses/b1/crm/contacts");
    expect(await screen.findByText("Old Contact")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Switch business"), { target: { value: "b2" } });

    expect(await screen.findByText("New Contact")).toBeTruthy();
    expect(screen.queryByText("Old Contact")).toBeNull();
    await waitFor(() => expect(h.crm.listContacts).toHaveBeenCalledWith("b2", ""));
  });
});

describe("module navigation", () => {
  it("nav entries match GET /modules: allowed modules link, denied ones do not", async () => {
    renderAt("/businesses/b1/crm");
    expect(await screen.findByRole("link", { name: "Contacts" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Journal" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Staff" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Appointments" })).toBeNull();
    expect(h.crm.listModules).toHaveBeenCalledWith("b1");
  });

  it("the enabled-modules page lists denied modules with their reason", async () => {
    renderAt("/businesses/b1/crm/modules");
    const denied = await screen.findByText("not_in_plan");
    expect(denied.closest("[data-module]")?.getAttribute("data-module")).toBe("appointments");
    expect(document.querySelector('[data-module="contacts"]')).toBeTruthy();
  });

  it("enabled-modules page hides industry-incompatible modules entirely", async () => {
    const crm = h.crmProxy as unknown as Record<string, ReturnType<typeof vi.fn>>;
    crm.listModules.mockResolvedValue({
      modules: [
        { key: "contacts", label: "Contacts", allowed: true, reason: "ok" },
        { key: "vehicles", label: "Vehicles", allowed: false, reason: "incompatible" },
        { key: "appointments", label: "Appointments", allowed: false, reason: "not_in_plan" },
      ],
    });
    renderAt("/businesses/b1/crm/modules");
    await waitFor(() => expect(document.querySelector('[data-module="contacts"]')).toBeTruthy());
    expect(document.querySelector('[data-module="vehicles"]')).toBeNull();
    expect(screen.getByText("not_in_plan")).toBeTruthy();
  });
});

describe("business deletion", () => {
  it("deletes a business from My Businesses after confirm", async () => {
    const crm = h.crmProxy as unknown as Record<string, ReturnType<typeof vi.fn>>;
    crm.deleteBusiness.mockResolvedValue({ ok: true });
    vi.stubGlobal("confirm", vi.fn(() => true));
    try {
      renderAt("/businesses");
      expect(await screen.findByText("Alpha Spa")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Delete Alpha Spa" }));
      await waitFor(() => expect(crm.deleteBusiness).toHaveBeenCalledWith("b1"));
      await waitFor(() => expect(screen.queryByText("Alpha Spa")).toBeNull());
      expect(screen.getByText("Beta Autos")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("industry module pages", () => {
  function crmFns() {
    return h.crmProxy as unknown as Record<string, ReturnType<typeof vi.fn>>;
  }

  it("renders the treatments page for a beauty business when the module is allowed", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [
        { key: "contacts", label: "Contacts", allowed: true, reason: "allowed" },
        { key: "treatments", label: "Treatments", allowed: true, reason: "allowed" },
      ],
    });
    crm.listTreatments.mockResolvedValue({
      treatments: [{
        id: "tr1", businessId: "b1", contactId: "c1", appointmentId: null,
        employeeId: null, serviceId: null, notes: "Haircut done",
        performedAt: "2026-12-10T10:00:00.000Z",
        createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z",
      }],
    });
    crm.listEmployees.mockResolvedValue({ employees: [] });
    crm.listServices.mockResolvedValue({ services: [] });
    renderAt("/businesses/b1/crm/treatments");
    expect(await screen.findByText(/Haircut done/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Treatments" }).getAttribute("href")).toBe(
      "/businesses/b1/crm/treatments",
    );
  });

  it("does not link treatments in nav when the module is denied", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [
        { key: "contacts", label: "Contacts", allowed: true, reason: "allowed" },
        { key: "treatments", label: "Treatments", allowed: false, reason: "not_in_plan" },
      ],
    });
    renderAt("/businesses/b1/crm");
    expect(await screen.findByRole("link", { name: "Contacts" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Treatments" })).toBeNull();
  });

  it("renders the repair-orders page for an auto business", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [
        { key: "contacts", label: "Contacts", allowed: true, reason: "allowed" },
        { key: "repair_orders", label: "Repair orders", allowed: true, reason: "allowed" },
      ],
    });
    crm.listRepairOrders.mockResolvedValue({
      repairOrders: [{
        id: "ro1", businessId: "b2", contactId: "c2", vehicleId: "v1",
        appointmentId: null, number: "WO-101", status: "open",
        complaint: "Brakes noise", workSummary: null,
        createdAt: "2026-12-11T09:00:00.000Z", updatedAt: "2026-12-11T09:00:00.000Z",
      }],
    });
    crm.listVehicles.mockResolvedValue({ vehicles: [] });
    renderAt("/businesses/b2/crm/repair-orders");
    expect(await screen.findByText(/WO-101/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Repair orders" }).getAttribute("href")).toBe(
      "/businesses/b2/crm/repair-orders",
    );
  });

  it("clears the treatment draft when switching business", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [
        { key: "contacts", label: "Contacts", allowed: true, reason: "allowed" },
        { key: "treatments", label: "Treatments", allowed: true, reason: "allowed" },
      ],
    });
    crm.listTreatments.mockResolvedValue({ treatments: [] });
    crm.listEmployees.mockResolvedValue({ employees: [] });
    crm.listServices.mockResolvedValue({ services: [] });
    crm.listAppointments.mockResolvedValue({ appointments: [] });
    renderAt("/businesses/b1/crm/treatments");
    const notes = await screen.findByLabelText("Treatment notes") as HTMLInputElement;
    fireEvent.change(notes, { target: { value: "draft from Alpha" } });
    expect(notes.value).toBe("draft from Alpha");

    fireEvent.change(screen.getByLabelText("Switch business"), { target: { value: "b2" } });

    await waitFor(() => expect((screen.getByLabelText("Treatment notes") as HTMLInputElement).value).toBe(""));
  });

  it("treatments form offers an optional appointment link", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [{ key: "treatments", label: "Treatments", allowed: true, reason: "allowed" }],
    });
    crm.listTreatments.mockResolvedValue({ treatments: [] });
    crm.listEmployees.mockResolvedValue({ employees: [] });
    crm.listServices.mockResolvedValue({ services: [] });
    crm.listAppointments.mockResolvedValue({
      appointments: [{ id: "ap1", startsAt: "2026-12-20T10:00:00.000Z" }],
    });
    renderAt("/businesses/b1/crm/treatments");
    expect(await screen.findByLabelText("Treatment appointment")).toBeTruthy();
  });

  it("renders the vehicles page with the business fleet", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [{ key: "vehicles", label: "Vehicles", allowed: true, reason: "allowed" }],
    });
    crm.listVehicles.mockResolvedValue({
      vehicles: [{
        id: "v1", businessId: "b1", contactId: "c1", make: "Kia", model: "Rio",
        plate: "A123BC", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
      }],
    });
    renderAt("/businesses/b1/crm/vehicles");
    expect(await screen.findByText(/Kia Rio/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Vehicles" }).getAttribute("href")).toBe(
      "/businesses/b1/crm/vehicles",
    );
  });

  it("creates a treatment from the form", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [{ key: "treatments", label: "Treatments", allowed: true, reason: "allowed" }],
    });
    crm.listTreatments.mockResolvedValue({ treatments: [] });
    crm.listEmployees.mockResolvedValue({ employees: [] });
    crm.listServices.mockResolvedValue({ services: [] });
    crm.listAppointments.mockResolvedValue({ appointments: [] });
    crm.createTreatment.mockResolvedValue({
      treatment: {
        id: "tr9", businessId: "b1", contactId: "c1", appointmentId: null,
        employeeId: null, serviceId: null, notes: "New note", performedAt: null,
        createdAt: "2026-12-12T00:00:00.000Z", updatedAt: "2026-12-12T00:00:00.000Z",
      },
    });
    renderAt("/businesses/b1/crm/treatments");
    await screen.findByRole("option", { name: "Old Contact" });
    fireEvent.change(screen.getByLabelText("Treatment contact"), { target: { value: "c1" } });
    fireEvent.change(screen.getByLabelText("Treatment notes"), { target: { value: "New note" } });
    fireEvent.click(screen.getByRole("button", { name: /add treatment/i }));
    expect(await screen.findByText(/New note/)).toBeTruthy();
    expect(crm.createTreatment).toHaveBeenCalledWith("b1", expect.objectContaining({
      contactId: "c1", notes: "New note", performedAt: null,
    }));
  });

  it("edits a treatment and preserves the exact performedAt instant when untouched", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [{ key: "treatments", label: "Treatments", allowed: true, reason: "allowed" }],
    });
    crm.listTreatments.mockResolvedValue({
      treatments: [{
        id: "tr1", businessId: "b1", contactId: "c1", appointmentId: null,
        employeeId: null, serviceId: null, notes: "Old note",
        performedAt: "2026-12-10T10:15:30.000Z",
        createdAt: "2026-12-10T10:15:30.000Z", updatedAt: "2026-12-10T10:15:30.000Z",
      }],
    });
    crm.listEmployees.mockResolvedValue({ employees: [] });
    crm.listServices.mockResolvedValue({ services: [] });
    crm.listAppointments.mockResolvedValue({ appointments: [] });
    crm.updateTreatment.mockResolvedValue({
      treatment: {
        id: "tr1", businessId: "b1", contactId: "c1", appointmentId: null,
        employeeId: null, serviceId: null, notes: "Edited note",
        performedAt: "2026-12-10T10:15:30.000Z",
        createdAt: "2026-12-10T10:15:30.000Z", updatedAt: "2026-12-10T10:15:30.000Z",
      },
    });
    renderAt("/businesses/b1/crm/treatments");
    fireEvent.click(await screen.findByRole("button", { name: /^edit$/i }));
    const notes = await screen.findByLabelText("Treatment notes") as HTMLInputElement;
    expect(notes.value).toBe("Old note");
    fireEvent.change(notes, { target: { value: "Edited note" } });
    fireEvent.click(screen.getByRole("button", { name: /save treatment/i }));
    expect(await screen.findByText(/Edited note/)).toBeTruthy();
    expect(crm.updateTreatment).toHaveBeenCalledWith("b1", "tr1", expect.objectContaining({
      notes: "Edited note",
      performedAt: "2026-12-10T10:15:30.000Z",
    }));
  });

  it("shows the server error when a repair order number is duplicated", async () => {
    const crm = crmFns();
    crm.listModules.mockResolvedValue({
      modules: [{ key: "repair_orders", label: "Repair orders", allowed: true, reason: "allowed" }],
    });
    crm.listRepairOrders.mockResolvedValue({ repairOrders: [] });
    crm.listVehicles.mockResolvedValue({
      vehicles: [{
        id: "v1", businessId: "b2", contactId: "c2", make: "Kia", model: "Rio",
        plate: null, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
      }],
    });
    crm.listAppointments.mockResolvedValue({ appointments: [] });
    crm.createRepairOrder.mockRejectedValue(new Error("HTTP 409: repair order number already exists"));
    renderAt("/businesses/b2/crm/repair-orders");
    await screen.findByRole("option", { name: /Kia Rio/ });
    fireEvent.change(screen.getByLabelText("Repair order contact"), { target: { value: "c2" } });
    fireEvent.change(screen.getByLabelText("Repair order vehicle"), { target: { value: "v1" } });
    fireEvent.change(screen.getByLabelText("Repair order number"), { target: { value: "WO-999" } });
    fireEvent.click(screen.getByRole("button", { name: /add repair order/i }));
    expect(await screen.findByText(/already exists/i)).toBeTruthy();
  });
});

describe("create business wizard", () => {
  it("walks industry → template → details → review and lands in the workspace", async () => {
    const crm = h.crmProxy as unknown as Record<string, ReturnType<typeof vi.fn>>;
    crm.listTemplates.mockResolvedValue({
      templates: [{
        id: "t1", key: "beauty-basic", name: "Beauty Basic", industryKey: "beauty_salon",
        version: 1, versionId: "tv1",
      }],
    });
    renderAt("/businesses/new");
    fireEvent.click(await screen.findByLabelText(/beauty salon/i));
    fireEvent.click(screen.getByRole("button", { name: /^continue$/i }));

    fireEvent.click(await screen.findByLabelText(/beauty basic/i));
    fireEvent.click(screen.getByRole("button", { name: /^continue$/i }));

    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "My Salon" } });
    fireEvent.click(screen.getByRole("button", { name: /^continue$/i }));

    expect(await screen.findByText(/my salon/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /create business/i }));

    expect(await screen.findByRole("heading", { name: "Alpha Spa" })).toBeTruthy();
    expect(crm.createBusiness).toHaveBeenCalledWith(expect.objectContaining({
      name: "My Salon",
      industry: "beauty_salon",
      templateVersionId: "tv1",
    }));
  });
});

describe("platform admin guard", () => {
  it("denies /admin to an ordinary user without an admin token", async () => {
    renderAt("/admin");
    expect(await screen.findByText(/platform admin access required/i)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Templates" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Plans" })).toBeNull();
  });
});
