import type {
  Appointment,
  Business,
  BusinessConfig,
  CrmAgent,
  Contact,
  Employee,
  IndustryKey,
  JournalEvent,
  RepairOrder,
  Service,
  Slot,
  TreatmentRecord,
  Vehicle,
} from "./types";

// Self-contained CRM client: same pattern as lib/api.ts, but no shared import.
const API_BASE = import.meta.env.VITE_API_URL ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let code: string | undefined;
    let field: string | undefined;
    try {
      const body = await res.clone().json() as { error?: string; code?: string; field?: string; message?: string };
      if (body.error) msg += `: ${body.error}`;
      else if (body.message) msg += `: ${body.message}`;
      code = body.code;
      field = body.field;
    } catch {
      try { const t = await res.clone().text(); if (t) msg += `: ${t.slice(0, 200)}`; } catch {}
    }
    const err = new Error(msg) as Error & { code?: string; field?: string; httpStatus?: number };
    err.code = code;
    err.field = field;
    err.httpStatus = res.status;
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const INDUSTRY_KEYS = ["beauty_salon", "auto_service"] as const;

export function isIndustryKey(value: unknown): value is IndustryKey {
  return typeof value === "string" && (INDUSTRY_KEYS as readonly string[]).includes(value);
}

export const INDUSTRY_LABELS: Record<IndustryKey, string> = {
  beauty_salon: "Beauty salon",
  auto_service: "Auto service",
};

export function industryLabel(key: IndustryKey): string {
  return INDUSTRY_LABELS[key];
}

const enc = encodeURIComponent;

export function businessPath(businessId: string): string {
  return `/api/businesses/${enc(businessId)}`;
}

export function contactsPath(businessId: string, q?: string): string {
  const search = q?.trim();
  return `${businessPath(businessId)}/contacts${search ? `?q=${enc(search)}` : ""}`;
}

function withQuery(path: string, params: Record<string, string | number | undefined | null>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
  }
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

function send(method: "POST" | "PUT", data: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) };
}

type ContactData = { name: string; phone: string; note?: string | null };
type EmployeeData = { name: string; specialization?: string | null };
type ServiceData = { name: string; durationMinutes: number };
type VehicleData = { contactId: string; make: string; model: string; plate?: string | null };
type TreatmentData = {
  contactId: string;
  appointmentId?: string | null;
  employeeId?: string | null;
  serviceId?: string | null;
  notes?: string | null;
  performedAt?: string | null;
};
type RepairOrderData = {
  contactId: string;
  vehicleId: string;
  number: string;
  status?: string;
  appointmentId?: string | null;
  complaint?: string | null;
  workSummary?: string | null;
};
type AppointmentData = {
  contactId: string;
  employeeId?: string | null;
  serviceId?: string | null;
  vehicleId?: string | null;
  status: string;
  startsAt: string;
  endsAt: string;
  note?: string | null;
};

export type PublishedTemplate = {
  id: string;
  key: string;
  name: string;
  industryKey: IndustryKey;
  version: number | null;
  versionId: string | null;
};

export const crmApi = {
  listBusinesses: () => request<{ businesses: Business[] }>("/api/businesses"),
  listTemplates: () => request<{ templates: PublishedTemplate[] }>("/api/templates"),
  createBusiness: (data: {
    name: string;
    industry: IndustryKey;
    timezone?: string;
    templateVersionId?: string;
  }) => request<{ business: Business }>("/api/businesses", send("POST", data)),
  updateBusiness: (businessId: string, data: { name?: string; timezone?: string }) =>
    request<{ business: Business }>(businessPath(businessId), send("PUT", data)),
  updateConfig: (businessId: string, config: BusinessConfig) =>
    request<{ business: Business }>(`${businessPath(businessId)}/config`, send("PUT", { config })),
  deleteBusiness: (businessId: string) =>
    request<{ ok: true }>(businessPath(businessId), { method: "DELETE" }),
  listModules: (businessId: string) =>
    request<{ modules: { key: string; label: string; allowed: boolean; reason: string }[] }>(
      `${businessPath(businessId)}/modules`,
    ),

  listBusinessAgents: (businessId: string) =>
    request<{ agents: CrmAgent[]; unassignedCount: number }>(`${businessPath(businessId)}/agents`),
  assignAgent: (businessId: string, agentId: string, assign: boolean) =>
    request<{ ok: true }>(`${businessPath(businessId)}/agents/${enc(agentId)}/assign`, send("POST", { assign })),

  listContacts: (businessId: string, q?: string) =>
    request<{ contacts: Contact[] }>(contactsPath(businessId, q)),
  createContact: (businessId: string, data: ContactData) =>
    request<{ contact: Contact }>(`${businessPath(businessId)}/contacts`, send("POST", data)),
  updateContact: (businessId: string, id: string, data: Partial<ContactData>) =>
    request<{ contact: Contact }>(`${businessPath(businessId)}/contacts/${enc(id)}`, send("PUT", data)),
  deleteContact: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/contacts/${enc(id)}`, { method: "DELETE" }),

  listEmployees: (businessId: string) =>
    request<{ employees: Employee[] }>(`${businessPath(businessId)}/employees`),
  createEmployee: (businessId: string, data: EmployeeData) =>
    request<{ employee: Employee }>(`${businessPath(businessId)}/employees`, send("POST", data)),
  updateEmployee: (businessId: string, id: string, data: Partial<EmployeeData>) =>
    request<{ employee: Employee }>(`${businessPath(businessId)}/employees/${enc(id)}`, send("PUT", data)),
  deleteEmployee: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/employees/${enc(id)}`, { method: "DELETE" }),

  listServices: (businessId: string) =>
    request<{ services: Service[] }>(`${businessPath(businessId)}/services`),
  createService: (businessId: string, data: ServiceData) =>
    request<{ service: Service }>(`${businessPath(businessId)}/services`, send("POST", data)),
  updateService: (businessId: string, id: string, data: Partial<ServiceData>) =>
    request<{ service: Service }>(`${businessPath(businessId)}/services/${enc(id)}`, send("PUT", data)),
  deleteService: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/services/${enc(id)}`, { method: "DELETE" }),

  listVehicles: (businessId: string, contactId?: string) =>
    request<{ vehicles: Vehicle[] }>(withQuery(`${businessPath(businessId)}/vehicles`, { contactId })),
  createVehicle: (businessId: string, data: VehicleData) =>
    request<{ vehicle: Vehicle }>(`${businessPath(businessId)}/vehicles`, send("POST", data)),
  updateVehicle: (businessId: string, id: string, data: Partial<VehicleData>) =>
    request<{ vehicle: Vehicle }>(`${businessPath(businessId)}/vehicles/${enc(id)}`, send("PUT", data)),
  deleteVehicle: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/vehicles/${enc(id)}`, { method: "DELETE" }),

  listTreatments: (businessId: string, contactId?: string) =>
    request<{ treatments: TreatmentRecord[] }>(withQuery(`${businessPath(businessId)}/treatments`, { contactId })),
  createTreatment: (businessId: string, data: TreatmentData) =>
    request<{ treatment: TreatmentRecord }>(`${businessPath(businessId)}/treatments`, send("POST", data)),
  updateTreatment: (businessId: string, id: string, data: Partial<TreatmentData>) =>
    request<{ treatment: TreatmentRecord }>(`${businessPath(businessId)}/treatments/${enc(id)}`, send("PUT", data)),
  deleteTreatment: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/treatments/${enc(id)}`, { method: "DELETE" }),

  listRepairOrders: (businessId: string, contactId?: string) =>
    request<{ repairOrders: RepairOrder[] }>(withQuery(`${businessPath(businessId)}/repair-orders`, { contactId })),
  createRepairOrder: (businessId: string, data: RepairOrderData) =>
    request<{ repairOrder: RepairOrder }>(`${businessPath(businessId)}/repair-orders`, send("POST", data)),
  updateRepairOrder: (businessId: string, id: string, data: Partial<RepairOrderData>) =>
    request<{ repairOrder: RepairOrder }>(`${businessPath(businessId)}/repair-orders/${enc(id)}`, send("PUT", data)),
  deleteRepairOrder: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/repair-orders/${enc(id)}`, { method: "DELETE" }),

  listAppointments: (businessId: string, filters?: {
    from?: string; to?: string; employeeId?: string; contactId?: string; status?: string;
  }) => request<{ appointments: Appointment[] }>(withQuery(`${businessPath(businessId)}/appointments`, filters ?? {})),
  createAppointment: (businessId: string, data: AppointmentData) =>
    request<{ appointment: Appointment }>(`${businessPath(businessId)}/appointments`, send("POST", data)),
  updateAppointment: (businessId: string, id: string, data: Partial<AppointmentData>) =>
    request<{ appointment: Appointment }>(`${businessPath(businessId)}/appointments/${enc(id)}`, send("PUT", data)),
  deleteAppointment: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/appointments/${enc(id)}`, { method: "DELETE" }),

  listSlots: (businessId: string, day: string, employeeId: string, serviceId?: string) =>
    request<{ slots: Slot[] }>(withQuery(`${businessPath(businessId)}/slots`, { day, employeeId, serviceId })),

  getJournal: (businessId: string, days?: number) =>
    request<{ events: JournalEvent[]; businessCount: number }>(withQuery(`${businessPath(businessId)}/journal`, { days })),
};
