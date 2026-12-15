import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { MODULE_KEYS } from "../src/crm/services/authorization.js";
import { templateConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    business: { findUnique: vi.fn() },
    industryModule: { findMany: vi.fn() },
    contact: { findFirst: vi.fn() },
    employee: { findFirst: vi.fn() },
    service: { findFirst: vi.fn() },
    vehicle: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    appointment: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    treatmentRecord: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    repairOrder: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), findUnique: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

// Real post-cleanup matrix (vehicles_cleanup / cross_module_cleanup):
// treatments is beauty-only; vehicles and repair_orders are auto-only.
const BEAUTY_MODULES = ["contacts", "staff", "services", "appointments", "journal", "treatments"];
const AUTO_MODULES = ["contacts", "staff", "services", "appointments", "journal", "vehicles", "repair_orders"];

// Policy facts: entitled by the default plan (every catalog module);
// compatible + activated = own industry's rows only; activation can be
// flipped off per module for deny tests.
function setPolicy(industry: string, disabled: string[] = []) {
  const compatible = industry === "beauty_salon" ? BEAUTY_MODULES : AUTO_MODULES;
  mockPrisma.business.findUnique.mockResolvedValue({
    industry,
    planId: "default",
    businessModules: compatible.map((moduleKey) => ({ moduleKey, enabled: !disabled.includes(moduleKey) })),
    plan: { modules: MODULE_KEYS.map((moduleKey) => ({ moduleKey })) },
  });
  mockPrisma.industryModule.findMany.mockResolvedValue(compatible.map((moduleKey) => ({ moduleKey })));
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const token = signSession({ userId: "u1" }, SECRET, 3600);
const headers = { cookie: `session=${token}` };
const membership = {
  businessId: "b1", userId: "u1", role: "owner",
  business: { id: "b1", name: "B", industry: "beauty_salon", config: templateConfig("beauty_salon", "UTC") },
};

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
  setPolicy("beauty_salon");
  mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
  mockPrisma.employee.findFirst.mockResolvedValue({ id: "e1" });
  mockPrisma.service.findFirst.mockResolvedValue({ id: "s1" });
  mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1" });
  mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v1", contactId: "c1" });
  mockPrisma.appointment.findFirst.mockResolvedValue({ id: "ap1" });
  mockPrisma.repairOrder.findUnique.mockResolvedValue({ id: "ro1", contactId: "c1", vehicleId: "v1" });
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

const treatmentPayload = {
  contactId: "c1", employeeId: "e1", serviceId: "s1", appointmentId: "ap1",
  notes: "Haircut + color", performedAt: "2026-12-11T10:00:00.000Z",
};

describe("post-cleanup compatibility matrix", () => {
  it("denies vehicles for a beauty_salon business — vehicles is auto-only", async () => {
    setPolicy("beauty_salon");
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/vehicles", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "vehicles module disabled" });
    expect(mockPrisma.vehicle.findMany).not.toHaveBeenCalled();
  });
});

describe("treatments (beauty extension)", () => {
  beforeEach(() => setPolicy("beauty_salon"));

  it("requires a session", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/treatments" });
    expect(res.statusCode).toBe(401);
  });

  it("404s a non-member before any data access", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/treatments", headers, payload: treatmentPayload });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.treatmentRecord.create).not.toHaveBeenCalled();
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
  });

  it("404s when the treatments module is disabled for the business", async () => {
    setPolicy("beauty_salon", ["treatments"]);
    const app = await buildApp();
    apps.push(app);
    for (const request of [
      { method: "GET", url: "/api/businesses/b1/treatments" },
      { method: "POST", url: "/api/businesses/b1/treatments", payload: treatmentPayload },
    ] as const) {
      const res = await app.inject({ ...request, headers });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "treatments module disabled" });
    }
    expect(mockPrisma.treatmentRecord.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.treatmentRecord.create).not.toHaveBeenCalled();
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
  });

  it("404s for an auto_service business (treatments is not compatible)", async () => {
    setPolicy("auto_service");
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/treatments", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "treatments module disabled" });
    expect(mockPrisma.treatmentRecord.findMany).not.toHaveBeenCalled();
  });

  it("lists treatments scoped to the business", async () => {
    const rows = [{ id: "tr1", contactId: "c1" }];
    mockPrisma.treatmentRecord.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/treatments", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ treatments: rows });
    expect(mockPrisma.treatmentRecord.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { businessId: "b1" },
    }));
  });

  it("creates a treatment history record referencing Core rows", async () => {
    mockPrisma.treatmentRecord.create.mockResolvedValue({ id: "tr1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/treatments", headers, payload: treatmentPayload });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ treatment: { id: "tr1" } });
    expect(mockPrisma.contact.findFirst).toHaveBeenCalledWith({ where: { id: "c1", businessId: "b1" } });
    expect(mockPrisma.employee.findFirst).toHaveBeenCalledWith({ where: { id: "e1", businessId: "b1" } });
    expect(mockPrisma.service.findFirst).toHaveBeenCalledWith({ where: { id: "s1", businessId: "b1" } });
    expect(mockPrisma.appointment.findFirst).toHaveBeenCalledWith({ where: { id: "ap1", businessId: "b1" } });
    expect(mockPrisma.treatmentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "b1", contactId: "c1", employeeId: "e1", serviceId: "s1", appointmentId: "ap1",
        notes: "Haircut + color", performedAt: new Date("2026-12-11T10:00:00.000Z"),
      }),
    });
  });

  it("creates with only a contact (optional refs stay null and are not queried)", async () => {
    mockPrisma.treatmentRecord.create.mockResolvedValue({ id: "tr1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/treatments", headers, payload: { contactId: "c1" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.employee.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.service.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.treatmentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ contactId: "c1", employeeId: null, serviceId: null, appointmentId: null }),
    });
  });

  it("400s without a contactId", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/treatments", headers, payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "contactId" });
    expect(mockPrisma.treatmentRecord.create).not.toHaveBeenCalled();
  });

  it("400s on an invalid performedAt", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/treatments", headers,
      payload: { contactId: "c1", performedAt: "not-a-date" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "performedAt" });
    expect(mockPrisma.treatmentRecord.create).not.toHaveBeenCalled();
  });

  it.each([
    ["contact", () => mockPrisma.contact.findFirst.mockResolvedValue(null), "contact_not_found", "contactId"],
    ["employee", () => mockPrisma.employee.findFirst.mockResolvedValue(null), "employee_not_found", "employeeId"],
    ["service", () => mockPrisma.service.findFirst.mockResolvedValue(null), "service_not_found", "serviceId"],
    ["appointment", () => mockPrisma.appointment.findFirst.mockResolvedValue(null), "appointment_not_found", "appointmentId"],
  ])("rejects a cross-business %s reference", async (_label, breakRef, code, field) => {
    breakRef();
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/treatments", headers, payload: treatmentPayload });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code, field });
    expect(mockPrisma.treatmentRecord.create).not.toHaveBeenCalled();
  });

  it("updates a treatment record", async () => {
    mockPrisma.treatmentRecord.update.mockResolvedValue({ id: "tr1", notes: "Updated" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/treatments/tr1", headers, payload: { notes: "Updated" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.treatmentRecord.update).toHaveBeenCalledWith({
      where: { id: "tr1", businessId: "b1" }, data: { notes: "Updated" },
    });
  });

  it("clears performedAt when null is sent", async () => {
    mockPrisma.treatmentRecord.update.mockResolvedValue({ id: "tr1", performedAt: null });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/treatments/tr1", headers, payload: { performedAt: null },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.treatmentRecord.update).toHaveBeenCalledWith({
      where: { id: "tr1", businessId: "b1" }, data: { performedAt: null },
    });
  });

  it("rejects a cross-business employee on update", async () => {
    mockPrisma.employee.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/treatments/tr1", headers, payload: { employeeId: "foreign" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "employee_not_found" });
    expect(mockPrisma.treatmentRecord.update).not.toHaveBeenCalled();
  });

  it("deletes a treatment record, 404 once gone", async () => {
    mockPrisma.treatmentRecord.delete.mockResolvedValue({ id: "tr1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/treatments/tr1", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    mockPrisma.treatmentRecord.delete.mockRejectedValue(Object.assign(new Error("nf"), { code: "P2025" }));
    const gone = await app.inject({ method: "DELETE", url: "/api/businesses/b1/treatments/nope", headers });
    expect(gone.statusCode).toBe(404);
    expect(gone.json()).toEqual({ error: "treatment not found" });
  });
});

const repairPayload = {
  contactId: "c1", vehicleId: "v1", appointmentId: "ap1",
  number: "RO-1", complaint: "Brakes squeak",
};

describe("repair orders (auto extension)", () => {
  beforeEach(() => setPolicy("auto_service"));

  it("404s for a beauty_salon business (repair_orders is not compatible)", async () => {
    setPolicy("beauty_salon");
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/repair-orders", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "repair orders module disabled" });
    expect(mockPrisma.repairOrder.findMany).not.toHaveBeenCalled();
  });

  it("404s when the repair_orders module is disabled for the business", async () => {
    setPolicy("auto_service", ["repair_orders"]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/repair-orders", headers, payload: repairPayload });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "repair orders module disabled" });
    expect(mockPrisma.repairOrder.create).not.toHaveBeenCalled();
    expect(mockPrisma.vehicle.findFirst).not.toHaveBeenCalled();
  });

  it("lists repair orders scoped to the business", async () => {
    const rows = [{ id: "ro1", number: "RO-1" }];
    mockPrisma.repairOrder.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/repair-orders", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ repairOrders: rows });
    expect(mockPrisma.repairOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { businessId: "b1" },
    }));
  });

  it("creates a repair order as its own record — never as an Appointment", async () => {
    mockPrisma.repairOrder.create.mockResolvedValue({ id: "ro1", number: "RO-1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/repair-orders", headers, payload: repairPayload });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ repairOrder: { id: "ro1", number: "RO-1" } });
    expect(mockPrisma.contact.findFirst).toHaveBeenCalledWith({ where: { id: "c1", businessId: "b1" } });
    expect(mockPrisma.vehicle.findFirst).toHaveBeenCalledWith({ where: { id: "v1", businessId: "b1" } });
    expect(mockPrisma.appointment.findFirst).toHaveBeenCalledWith({ where: { id: "ap1", businessId: "b1" } });
    expect(mockPrisma.repairOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "b1", contactId: "c1", vehicleId: "v1", appointmentId: "ap1",
        number: "RO-1", complaint: "Brakes squeak", status: "open",
      }),
    });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("400s without a number or a vehicleId", async () => {
    const app = await buildApp();
    apps.push(app);
    const noNumber = await app.inject({
      method: "POST", url: "/api/businesses/b1/repair-orders", headers,
      payload: { contactId: "c1", vehicleId: "v1" },
    });
    expect(noNumber.statusCode).toBe(400);
    expect(noNumber.json()).toMatchObject({ field: "number" });
    const noVehicle = await app.inject({
      method: "POST", url: "/api/businesses/b1/repair-orders", headers,
      payload: { contactId: "c1", number: "RO-2" },
    });
    expect(noVehicle.statusCode).toBe(400);
    expect(noVehicle.json()).toMatchObject({ field: "vehicleId" });
    expect(mockPrisma.repairOrder.create).not.toHaveBeenCalled();
  });

  it("409s a duplicate number within the business", async () => {
    mockPrisma.repairOrder.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/repair-orders", headers, payload: repairPayload });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "duplicate_number" });
  });

  it.each([
    ["contact", () => mockPrisma.contact.findFirst.mockResolvedValue(null), "contact_not_found", "contactId"],
    ["vehicle", () => mockPrisma.vehicle.findFirst.mockResolvedValue(null), "vehicle_not_found", "vehicleId"],
    ["appointment", () => mockPrisma.appointment.findFirst.mockResolvedValue(null), "appointment_not_found", "appointmentId"],
  ])("rejects a cross-business %s reference", async (_label, breakRef, code, field) => {
    breakRef();
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/repair-orders", headers, payload: repairPayload });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code, field });
    expect(mockPrisma.repairOrder.create).not.toHaveBeenCalled();
  });

  it("updates a repair order (status/work summary)", async () => {
    mockPrisma.repairOrder.update.mockResolvedValue({ id: "ro1", status: "done" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/repair-orders/ro1", headers,
      payload: { status: "done", workSummary: "Replaced pads" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.repairOrder.update).toHaveBeenCalledWith({
      where: { id: "ro1", businessId: "b1" },
      data: { status: "done", workSummary: "Replaced pads" },
    });
  });

  it("rejects a cross-business vehicle on update", async () => {
    mockPrisma.vehicle.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/repair-orders/ro1", headers, payload: { vehicleId: "foreign" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "vehicle_not_found" });
    expect(mockPrisma.repairOrder.update).not.toHaveBeenCalled();
  });

  it("deletes a repair order, 404 once gone", async () => {
    mockPrisma.repairOrder.delete.mockResolvedValue({ id: "ro1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/repair-orders/ro1", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    mockPrisma.repairOrder.delete.mockRejectedValue(Object.assign(new Error("nf"), { code: "P2025" }));
    const gone = await app.inject({ method: "DELETE", url: "/api/businesses/b1/repair-orders/nope", headers });
    expect(gone.statusCode).toBe(404);
    expect(gone.json()).toEqual({ error: "repair order not found" });
  });
});
