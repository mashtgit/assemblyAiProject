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
  modules: { vehicles: false },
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
  config: { ...config, modules: { vehicles: true } },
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
});

describe("platform admin guard", () => {
  it("denies /admin to an ordinary user without an admin token", async () => {
    renderAt("/admin");
    expect(await screen.findByText(/platform admin access required/i)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Templates" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Plans" })).toBeNull();
  });
});
