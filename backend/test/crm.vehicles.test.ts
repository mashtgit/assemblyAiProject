import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { templateConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => {
  const businessMember = { findFirst: vi.fn() };
  const business = { findUnique: vi.fn() };
  const industryModule = { findMany: vi.fn() };
  const contact = { findFirst: vi.fn() };
  const vehicle = { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() };
  const appointment = { count: vi.fn() };
  return { mockPrisma: { businessMember, business, industryModule, contact, vehicle, appointment } };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

// All four policy checks pass: compatible + entitled + activated (user permission is upstream).
const MODULES = ["contacts", "staff", "services", "appointments", "journal", "vehicles"];
function policyFacts(enabledVehicles = true) {
  return {
    industry: "auto_service",
    planId: "default",
    businessModules: MODULES.map((moduleKey) => ({
      moduleKey, enabled: moduleKey === "vehicles" ? enabledVehicles : true,
    })),
    plan: { modules: MODULES.map((moduleKey) => ({ moduleKey })) },
  };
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
  business: {
    id: "b1", name: "My garage", industry: "auto_service",
    config: templateConfig("auto_service", "UTC"),
  },
};
const vehiclePayload = { contactId: "c1", make: "Toyota", model: "Corolla", fuel: "Gasoline" };
const accessCases = [
  { method: "GET", url: "/api/businesses/b1/vehicles" },
  { method: "POST", url: "/api/businesses/b1/vehicles", payload: vehiclePayload },
  { method: "PUT", url: "/api/businesses/b1/vehicles/v1", payload: { make: "Toyota" } },
  { method: "DELETE", url: "/api/businesses/b1/vehicles/v1" },
] as const;

function expectNoVehicleDataAccess() {
  expect(mockPrisma.vehicle.findMany).not.toHaveBeenCalled();
  expect(mockPrisma.vehicle.create).not.toHaveBeenCalled();
  expect(mockPrisma.vehicle.update).not.toHaveBeenCalled();
  expect(mockPrisma.vehicle.delete).not.toHaveBeenCalled();
  expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
  expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
  mockPrisma.business.findUnique.mockResolvedValue(policyFacts());
  mockPrisma.industryModule.findMany.mockResolvedValue(MODULES.map((moduleKey) => ({ moduleKey })));
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("vehicles access control", () => {
  it("requires a session", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/vehicles" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
    expect(mockPrisma.businessMember.findFirst).not.toHaveBeenCalled();
  });

  it.each(accessCases)("404s on $method for a non-member before any data access", async (request) => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ ...request, headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.businessMember.findFirst).toHaveBeenCalledOnce();
    expectNoVehicleDataAccess();
  });

  it.each(accessCases)("404s on $method when the vehicles module is disabled", async (request) => {
    // the registry decides, not the config mirror: tables say off for this business
    mockPrisma.business.findUnique.mockResolvedValue(policyFacts(false));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ ...request, headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "vehicles module disabled" });
    expect(mockPrisma.businessMember.findFirst).toHaveBeenCalledOnce();
    expectNoVehicleDataAccess();
  });
});

describe("POST /api/businesses/:businessId/vehicles", () => {
  it("creates a trimmed vehicle scoped to the business and contact", async () => {
    const created = { id: "v1", businessId: "b1", contactId: "c1", make: "Toyota", model: "Corolla", fuel: "Gasoline", plate: null };
    mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1", businessId: "b1" });
    mockPrisma.vehicle.create.mockResolvedValue(created);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/vehicles", headers,
      payload: { contactId: "c1", make: "  Toyota  ", model: "  Corolla  ", fuel: "  Gasoline  " },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ vehicle: created });
    expect(mockPrisma.contact.findFirst).toHaveBeenCalledWith({ where: { id: "c1", businessId: "b1" } });
    expect(mockPrisma.vehicle.create).toHaveBeenCalledWith({
      data: { businessId: "b1", contactId: "c1", make: "Toyota", model: "Corolla", fuel: "Gasoline", plate: null },
    });
  });

  it("404s with contact_not_found for a contact outside the business", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/vehicles", headers, payload: vehiclePayload,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "contact_not_found", field: "contactId" });
    expect(mockPrisma.vehicle.create).not.toHaveBeenCalled();
  });

  it("400s when contactId is missing", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/vehicles", headers,
      payload: { make: "Toyota", model: "Corolla" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "contactId" });
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.vehicle.create).not.toHaveBeenCalled();
  });

  it.each([
    { field: "make", payload: { contactId: "c1", make: " ", model: "Corolla" } },
    { field: "make", payload: { contactId: "c1", make: "x".repeat(101), model: "Corolla" } },
    { field: "model", payload: { contactId: "c1", make: "Toyota", model: " " } },
    { field: "model", payload: { contactId: "c1", make: "Toyota", model: "x".repeat(101) } },
    { field: "plate", payload: { ...vehiclePayload, plate: " " } },
    { field: "plate", payload: { ...vehiclePayload, plate: "x".repeat(21) } },
    { field: "fuel", payload: { contactId: "c1", make: "Toyota", model: "Corolla" } },
    { field: "fuel", payload: { ...vehiclePayload, fuel: " " } },
    { field: "fuel", payload: { ...vehiclePayload, fuel: "x".repeat(101) } },
  ])("400s on invalid $field", async ({ field, payload }) => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/vehicles", headers, payload,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field });
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.vehicle.create).not.toHaveBeenCalled();
  });
});

describe("GET /api/businesses/:businessId/vehicles", () => {
  it("lists vehicles scoped to the business", async () => {
    const rows = [{ id: "v1", businessId: "b1", contactId: "c1" }];
    mockPrisma.vehicle.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/vehicles", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ vehicles: rows });
    expect(mockPrisma.vehicle.findMany).toHaveBeenCalledWith({
      where: { businessId: "b1" }, take: 100, orderBy: { createdAt: "desc" },
    });
  });

  it("filters vehicles by contactId within the business", async () => {
    mockPrisma.vehicle.findMany.mockResolvedValue([]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/vehicles?contactId=c1", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ vehicles: [] });
    expect(mockPrisma.vehicle.findMany).toHaveBeenCalledWith({
      where: { businessId: "b1", contactId: "c1" }, take: 100, orderBy: { createdAt: "desc" },
    });
  });
});

describe("PUT /api/businesses/:businessId/vehicles/:id", () => {
  it("updates a vehicle scoped by id and businessId", async () => {
    const updated = { id: "v1", businessId: "b1", contactId: "c2", make: "Honda", model: "Civic", plate: "ABC-123" };
    mockPrisma.contact.findFirst.mockResolvedValue({ id: "c2", businessId: "b1" });
    mockPrisma.vehicle.update.mockResolvedValue(updated);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/vehicles/v1", headers,
      payload: { contactId: "c2", make: " Honda ", model: " Civic ", plate: " ABC-123 " },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ vehicle: updated });
    expect(mockPrisma.contact.findFirst).toHaveBeenCalledWith({ where: { id: "c2", businessId: "b1" } });
    expect(mockPrisma.vehicle.update).toHaveBeenCalledWith({
      where: { id: "v1", businessId: "b1" },
      data: { contactId: "c2", make: "Honda", model: "Civic", plate: "ABC-123" },
    });
  });

  it("updates fuel and clears it with null", async () => {
    mockPrisma.vehicle.update.mockResolvedValue({ id: "v1", make: "Toyota", model: "Corolla", fuel: null, plate: null });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/vehicles/v1", headers, payload: { fuel: null },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.vehicle.update).toHaveBeenCalledWith({
      where: { id: "v1", businessId: "b1" }, data: { fuel: null },
    });
    const bad = await app.inject({
      method: "PUT", url: "/api/businesses/b1/vehicles/v1", headers, payload: { fuel: " " },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ field: "fuel" });
  });

  it("404s with contact_not_found when changing to an unknown contact", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/vehicles/v1", headers, payload: { contactId: "other" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "contact_not_found", field: "contactId" });
    expect(mockPrisma.vehicle.update).not.toHaveBeenCalled();
  });

  it("400s on an empty update", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/vehicles/v1", headers, payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "empty_update" });
    expect(mockPrisma.vehicle.update).not.toHaveBeenCalled();
  });

  it("404s when the update matches no row", async () => {
    mockPrisma.vehicle.update.mockRejectedValue(Object.assign(new Error("Record not found"), { code: "P2025" }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/vehicles/v1", headers, payload: { make: "Honda" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "vehicle not found" });
  });

  it("rethrows non-P2025 update errors", async () => {
    mockPrisma.vehicle.update.mockRejectedValue(new Error("database unavailable"));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/vehicles/v1", headers, payload: { make: "Honda" },
    });
    expect(res.statusCode).toBe(500);
  });
});

describe("DELETE /api/businesses/:businessId/vehicles/:id", () => {
  it("409s with in_use when appointments reference the vehicle", async () => {
    mockPrisma.appointment.count.mockResolvedValue(1);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/vehicles/v1", headers });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "in_use" });
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({ where: { businessId: "b1", vehicleId: "v1" } });
    expect(mockPrisma.vehicle.delete).not.toHaveBeenCalled();
  });

  it("404s when the delete matches no row", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.vehicle.delete.mockRejectedValue(Object.assign(new Error("Record not found"), { code: "P2025" }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/vehicles/v1", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "vehicle not found" });
  });

  it("rethrows non-P2025 delete errors", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.vehicle.delete.mockRejectedValue(new Error("database unavailable"));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/vehicles/v1", headers });
    expect(res.statusCode).toBe(500);
  });

  it("deletes a vehicle with no appointments", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.vehicle.delete.mockResolvedValue({ id: "v1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/vehicles/v1", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(mockPrisma.vehicle.delete).toHaveBeenCalledWith({ where: { id: "v1", businessId: "b1" } });
  });
});
