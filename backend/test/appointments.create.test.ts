import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { allModuleKeys } from "../src/crm/templates/index.js";
import { createAppointment, listFreeSlots } from "../src/crm/core/services/appointments.js";
import { templateConfig, type BusinessConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    contact: { findFirst: vi.fn() },
    employee: { findFirst: vi.fn() },
    service: { findFirst: vi.fn() },
    vehicle: { findFirst: vi.fn(), findUnique: vi.fn() },
    business: { findUnique: vi.fn() },
    industryModule: { findMany: vi.fn() },
    appointmentStatus: { findMany: vi.fn(), findFirst: vi.fn() },
    employeeService: { findUnique: vi.fn() },
    appointment: { count: vi.fn(), create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
// createAppointment serializes slot check+insert in a transaction (advisory lock).
Object.assign(mockPrisma, {
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
  $executeRaw: vi.fn(async () => 1),
  $executeRawUnsafe: vi.fn(async () => 1),
});

// Module policy: compatible + entitled + activated, so gated routes stay reachable.
const MODULES = allModuleKeys();
function policyFacts(disabled: string[] = []) {
  return {
    industry: "beauty_salon",
    planId: "default",
    businessModules: MODULES.map((moduleKey) => ({ moduleKey, enabled: !disabled.includes(moduleKey) })),
    plan: { modules: MODULES.map((moduleKey) => ({ moduleKey })) },
  };
}
function stubPolicy() {
  mockPrisma.business.findUnique.mockResolvedValue(policyFacts());
  mockPrisma.industryModule.findMany.mockResolvedValue(MODULES.map((moduleKey) => ({ moduleKey })));
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const token = signSession({ userId: "u1" }, SECRET, 3600);
const startsAt = "2026-12-10T10:00:00.000Z";
const endsAt = "2026-12-10T11:00:00.000Z";

function membership(config: BusinessConfig = templateConfig("beauty_salon", "Europe/Kyiv")) {
  return {
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "My salon", industry: "beauty_salon", config },
  };
}

function body(overrides: Record<string, unknown> = {}) {
  return { contactId: "c1", employeeId: "e1", status: "booked", startsAt, endsAt, ...overrides };
}

function post(app: FastifyInstance, payload: unknown, auth = true) {
  return app.inject({
    method: "POST", url: "/api/businesses/b1/appointments",
    headers: auth ? { cookie: `session=${token}` } : {},
    payload,
  });
}

function stubMember() {
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
  mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
  mockPrisma.employee.findFirst.mockResolvedValue({ id: "e1" });
  mockPrisma.service.findFirst.mockResolvedValue({ id: "s1" });
  mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1", contactId: "c1" });
  mockPrisma.appointmentStatus.findMany.mockResolvedValue([
    { key: "booked", kind: "active", isFinal: false },
    { key: "done", kind: "completed", isFinal: true },
    { key: "cancelled", kind: "cancelled", isFinal: true },
  ]);
  mockPrisma.appointment.count.mockResolvedValue(0);
  mockPrisma.employeeService.findUnique.mockResolvedValue({ id: "es1" });
  mockPrisma.appointment.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: "ap1", ...(data as object) }));
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction/$executeRaw are fns on the root mock
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  stubPolicy();
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("POST /api/businesses/:businessId/appointments", () => {
  it("404s when the appointments module is disabled", async () => {
    stubMember();
    mockPrisma.business.findUnique.mockResolvedValue(policyFacts(["appointments"]));
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "appointments module disabled" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("404s for a non-member before touching any related record", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("creates a manual appointment for a member", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ note: "first visit" }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ appointment: expect.objectContaining({ id: "ap1" }) });
    expect(mockPrisma.appointment.create).toHaveBeenCalledWith({
      data: {
        businessId: "b1", contactId: "c1", employeeId: "e1",
        serviceId: null, status: "booked",
        startsAt: new Date(startsAt), endsAt: new Date(endsAt),
        source: "manual", note: "first visit",
      },
    });
  });

  it("400s when the manual time is before opening hours", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({
      startsAt: "2026-12-10T05:00:00.000Z", // 07:00 Kyiv, opens 09:00
      endsAt: "2026-12-10T06:00:00.000Z",
    }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "outside working hours", code: "outside_working_hours", field: "startsAt",
    });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s a booking after midnight outside working hours", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    // 2026-12-10T23:10Z = 01:10 Kyiv on Friday: outside 09:00-18:00.
    const res = await post(app, body({
      startsAt: "2026-12-10T23:10:00.000Z",
      endsAt: "2026-12-11T00:10:00.000Z",
    }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "outside_working_hours" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s a booking on a day off", async () => {
    const config = templateConfig("beauty_salon", "Europe/Kyiv");
    config.schedule.daysOff = ["sun"];
    stubMember();
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    // 2026-12-13 is Sunday (daysOff).
    const res = await post(app, body({
      startsAt: "2026-12-13T10:00:00.000Z", // 12:00 Kyiv
      endsAt: "2026-12-13T11:00:00.000Z",
    }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "day_off" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s a booking inside the break", async () => {
    const config = templateConfig("beauty_salon", "Europe/Kyiv");
    config.schedule.hours = { openTime: "09:00", closeTime: "18:00", breakStart: "13:00", breakEnd: "14:00" };
    stubMember();
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({
      startsAt: "2026-12-10T11:30:00.000Z", // 13:30 Kyiv, inside the break
      endsAt: "2026-12-10T12:30:00.000Z",
    }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "outside_working_hours" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s a booking on a closed date", async () => {
    const config = templateConfig("beauty_salon", "Europe/Kyiv");
    config.schedule.closedDates = [{ date: "2026-01-02", note: "New Year" }];
    stubMember();
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({
      startsAt: "2026-01-02T10:00:00.000Z", // 12:00 Kyiv, on the closed date
      endsAt: "2026-01-02T11:00:00.000Z",
    }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "closed_date" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("derives endsAt from the service duration when endsAt is omitted", async () => {
    stubMember();
    mockPrisma.service.findFirst.mockResolvedValue({ id: "s1", durationMinutes: 90 });
    const app = await buildApp();
    apps.push(app);
    const payload = body({ serviceId: "s1" });
    delete (payload as { endsAt?: string }).endsAt;
    const res = await post(app, payload);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        startsAt: new Date(startsAt),
        endsAt: new Date("2026-12-10T11:30:00.000Z"),
        serviceId: "s1",
      }),
    });
  });

  it("defaults endsAt to 30 minutes when neither endsAt nor service is given", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const payload = body();
    delete (payload as { endsAt?: string }).endsAt;
    const res = await post(app, payload);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        startsAt: new Date(startsAt),
        endsAt: new Date("2026-12-10T10:30:00.000Z"),
      }),
    });
  });

  it("400s when the employee does not provide the selected service", async () => {
    stubMember();
    mockPrisma.employeeService.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ serviceId: "s1" }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "employee does not provide this service",
      code: "employee_not_eligible",
      field: "employeeId",
    });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("accepts the booking when the employee provides the service", async () => {
    stubMember();
    mockPrisma.employeeService.findUnique.mockResolvedValue({ id: "es1" });
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ serviceId: "s1" }));
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.employeeService.findUnique).toHaveBeenCalledWith({
      where: { businessId_employeeId_serviceId: { businessId: "b1", employeeId: "e1", serviceId: "s1" } },
    });
  });

  it("409s on a conflicting slot and creates when free", async () => {
    stubMember();
    mockPrisma.appointment.count.mockResolvedValueOnce(1);
    const app = await buildApp();
    apps.push(app);
    const taken = await post(app, body());
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toEqual({ error: expect.any(String), code: "slot_taken", field: "startsAt" });
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({
      where: {
        businessId: "b1", employeeId: "e1", status: { in: [] },
        startsAt: { lt: new Date(endsAt) }, endsAt: { gt: new Date(startsAt) },
      },
    });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();

    const free = await post(app, body());
    expect(free.statusCode).toBe(200);
    expect(mockPrisma.appointment.create).toHaveBeenCalledOnce();
  });

  it("skips conflict detection when no employee is assigned", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ employeeId: undefined }));
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ businessId: "b1", employeeId: null, source: "manual" }),
    }));
  });

  it("400s on an unknown status key", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ status: "unknown_key" }));
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_status");
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s when employeeId is a non-string type", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ employeeId: 42 }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "employeeId" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s when creating directly in a final status", async () => {
    stubMember();
    mockPrisma.appointmentStatus.findFirst.mockResolvedValue({ isFinal: true });
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({
      status: "done",
      config: {
        timezone: "UTC",
        statuses: [
          { key: "booked", label: "Booked", kind: "active" },
          { key: "done", label: "Done", kind: "completed" },
        ],
      },
    }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "status_transition_not_allowed" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s when creating in final status via config fallback (empty table)", async () => {
    stubMember();
    mockPrisma.appointmentStatus.findMany.mockResolvedValue([]);
    mockPrisma.appointmentStatus.findFirst.mockResolvedValue(null);
    mockPrisma.business.findUnique.mockResolvedValue({
      id: "b1",
      industry: "beauty_salon",
      planId: "default",
      config: {
        timezone: "UTC",
        statuses: [
          { key: "booked", label: "Booked", kind: "active" },
          { key: "done", label: "Done", kind: "completed" },
        ],
      },
    });
    mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v1", contactId: "c1" });
    const result = await createAppointment({
      businessId: "b1",
      actor: { kind: "user", id: "u1" },
      body: {
        contactId: "c1",
        employeeId: "e1",
        serviceId: "s1",
        vehicleId: "v1",
        status: "done",
        startsAt: new Date(startsAt),
        endsAt: new Date(endsAt),
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("status_transition_not_allowed");
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("404s when the contact belongs to another business", async () => {
    stubMember();
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "contact_not_found", field: "contactId" });
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s when endsAt is not after startsAt", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ endsAt: startsAt }));
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_range");
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });
});

function getSlots(app: FastifyInstance, query: string, auth = true) {
  return app.inject({
    method: "GET", url: `/api/businesses/b1/slots?${query}`,
    headers: auth ? { cookie: `session=${token}` } : {},
  });
}

describe("GET /api/businesses/:businessId/slots", () => {
  it("404s for a non-member before reading appointments", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await getSlots(app, "day=2026-12-10&employeeId=e1");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.appointment.findMany).not.toHaveBeenCalled();
  });

  it("returns business-hours slots without conflict filtering when employeeId is missing", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    for (const query of ["day=2027-01-05", "day=2027-01-05&employeeId="]) {
      const res = await getSlots(app, query);
      expect(res.statusCode).toBe(200);
      expect(res.json().slots).toHaveLength(35);
    }
    expect(mockPrisma.appointment.findMany).not.toHaveBeenCalled();
  });

  it("returns free slots using the business timezone and 30-minute default duration", async () => {
    stubMember();
    mockPrisma.appointment.findMany.mockResolvedValue([]);
    const app = await buildApp();
    apps.push(app);
    // 2027-01-05 is Tuesday (in the future): beauty_salon works 09:00-18:00 Kyiv (EET, UTC+2).
    const res = await getSlots(app, "day=2027-01-05&employeeId=e1");
    expect(res.statusCode).toBe(200);
    const slots = res.json().slots as { startsAt: string; endsAt: string }[];
    expect(slots).toHaveLength(35);
    expect(slots[0]).toEqual({ startsAt: "2027-01-05T07:00:00.000Z", endsAt: "2027-01-05T07:30:00.000Z" });
    expect(slots.at(-1)).toEqual({ startsAt: "2027-01-05T15:30:00.000Z", endsAt: "2027-01-05T16:00:00.000Z" });
    expect(mockPrisma.appointment.findMany).toHaveBeenCalledWith({
      where: {
        businessId: "b1", employeeId: "e1", status: { in: ["booked"] },
        startsAt: { gte: new Date("2027-01-04T22:00:00.000Z"), lt: new Date("2027-01-05T22:00:00.000Z") },
      },
    });
  });

  it("uses the service duration when serviceId is given", async () => {
    stubMember();
    mockPrisma.service.findFirst.mockResolvedValue({ id: "s1", durationMinutes: 120 });
    mockPrisma.appointment.findMany.mockResolvedValue([]);
    const app = await buildApp();
    apps.push(app);
    const res = await getSlots(app, "day=2027-01-05&employeeId=e1&serviceId=s1");
    expect(res.statusCode).toBe(200);
    const slots = res.json().slots as { startsAt: string }[];
    expect(slots.at(-1)?.startsAt).toBe("2027-01-05T14:00:00.000Z");
  });

  it("hides slots that already started before now", async () => {
    stubMember();
    mockPrisma.appointment.findMany.mockResolvedValue([]);
    const app = await buildApp();
    apps.push(app);
    const res = await getSlots(app, "day=2026-12-10&employeeId=e1");
    expect(res.statusCode).toBe(200);
    // Without an injected clock every slot of that past day is already over.
    expect(res.json().slots).toEqual([]);
  });

  it("keeps only slots starting after the given now", async () => {
    stubMember();
    mockPrisma.appointment.findMany.mockResolvedValue([]);
    const result = await listFreeSlots({
      businessId: "b1",
      day: "2026-12-10",
      employeeId: "e1",
      config: templateConfig("beauty_salon", "Europe/Kyiv"),
      now: new Date("2026-12-10T09:00:00.000Z"), // 11:00 Kyiv: 09:00-11:00 slots are over
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(26);
    expect(result.value[0].startsAt).toBe("2026-12-10T09:15:00.000Z");
    expect(result.value.at(-1)?.startsAt).toBe("2026-12-10T15:30:00.000Z");
  });

  it("404s for a service from another business", async () => {
    stubMember();
    mockPrisma.service.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await getSlots(app, "day=2026-12-10&employeeId=e1&serviceId=missing");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "service_not_found", field: "serviceId" });
    expect(mockPrisma.appointment.findMany).not.toHaveBeenCalled();
  });
});

describe("auto_service appointment rules", () => {
  function autoMembership() {
    return {
      businessId: "b1", userId: "u1", role: "owner",
      business: { id: "b1", name: "Garage", industry: "auto_service", config: templateConfig("auto_service", "Europe/Kyiv") },
    };
  }
  function stubAutoMember(make = "Toyota", fuel = "Gasoline") {
    mockPrisma.businessMember.findFirst.mockResolvedValue(autoMembership());
    mockPrisma.business.findUnique.mockResolvedValue({ ...policyFacts(), industry: "auto_service" });
    mockPrisma.industryModule.findMany.mockResolvedValue(MODULES.map((moduleKey) => ({ moduleKey })));
    mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
    mockPrisma.employee.findFirst.mockResolvedValue({ id: "e1" });
    mockPrisma.service.findFirst.mockResolvedValue({ id: "s1", durationMinutes: 60 });
    mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1", contactId: "c1", make, fuel });
    mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v1", contactId: "c1", make, fuel });
    mockPrisma.appointmentStatus.findMany.mockResolvedValue([
      { key: "booked", kind: "active", isFinal: false },
      { key: "done", kind: "completed", isFinal: true },
      { key: "cancelled", kind: "cancelled", isFinal: true },
    ]);
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.employeeService.findUnique.mockResolvedValue({ id: "es1" });
    mockPrisma.appointment.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: "ap1", ...(data as object) }));
  }

  it("requires a vehicle for auto service", async () => {
    stubAutoMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ serviceId: "s1" }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "vehicle_required", field: "vehicleId" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("requires a service for auto service", async () => {
    stubAutoMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ vehicleId: "v1" }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "service_required", field: "serviceId" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("rejects a vehicle make the business does not service", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ vehicleId: "v1", serviceId: "s1" }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "vehicle_make_not_serviceable", field: "vehicleId" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("rejects a vehicle fuel type the business does not service", async () => {
    stubAutoMember("Toyota", "LPG");
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ vehicleId: "v1", serviceId: "s1" }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "vehicle_fuel_not_serviceable", field: "vehicleId" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("accepts an appointment when vehicle and service are serviced", async () => {
    stubAutoMember("Toyota");
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ vehicleId: "v1", serviceId: "s1" }));
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ vehicleId: "v1", serviceId: "s1" }),
    });
  });

  it("400s when the vehicle belongs to a different contact", async () => {
    stubAutoMember();
    mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1", contactId: "c2" });
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ vehicleId: "v1", serviceId: "s1" }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "vehicle does not belong to contact",
      code: "vehicle_contact_mismatch",
      field: "vehicleId",
    });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("prefers service_required over vehicle_contact_mismatch on create", async () => {
    stubAutoMember();
    mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1", contactId: "c2" });
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ vehicleId: "v1" }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "service_required", field: "serviceId" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("requires a vehicle even when the vehicles module is disabled (unconditional rule)", async () => {
    stubAutoMember();
    mockPrisma.business.findUnique.mockResolvedValue({ ...policyFacts(["vehicles"]), industry: "auto_service" });
    mockPrisma.industryModule.findMany.mockResolvedValue(
      MODULES.filter((m) => m !== "vehicles").map((moduleKey) => ({ moduleKey })),
    );
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ serviceId: "s1" }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "vehicle_required", field: "vehicleId" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("creates a valid auto appointment regardless of the vehicles module activation", async () => {
    stubAutoMember("Toyota");
    mockPrisma.business.findUnique.mockResolvedValue({ ...policyFacts(["vehicles"]), industry: "auto_service" });
    mockPrisma.industryModule.findMany.mockResolvedValue(
      MODULES.filter((m) => m !== "vehicles").map((moduleKey) => ({ moduleKey })),
    );
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ vehicleId: "v1", serviceId: "s1" }));
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ vehicleId: "v1", serviceId: "s1" }),
    });
  });
});
