import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { MODULE_KEYS } from "../src/crm/core/services/authorization.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => {
  const businessMember = { findFirst: vi.fn() };
  const employee = { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() };
  const employeeService = { createMany: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() };
  const service = { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() };
  const appointment = { count: vi.fn() };
  const business = { findUnique: vi.fn() };
  const industryModule = { findMany: vi.fn() };
  return { mockPrisma: { businessMember, employee, employeeService, service, appointment, business, industryModule } };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
// tx = client in tests, as in crm.business-creation.test.ts.
Object.assign(mockPrisma, { $transaction: vi.fn(async (fn: (tx: typeof mockPrisma) => Promise<unknown>) => fn(mockPrisma)) });

// Module policy: compatible + entitled + activated, so gated routes stay reachable.
const MODULES = MODULE_KEYS.map((key) => key);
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
const headers = { cookie: `session=${token}` };
const membership = {
  businessId: "b1", userId: "u1", role: "owner",
  business: { id: "b1", name: "My salon", industry: "beauty_salon", config: {} },
};

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction is a fn, not a model
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
  stubPolicy();
  mockPrisma.employeeService.findMany.mockResolvedValue([]);
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("employees isolation", () => {
  it("404s on GET when the staff module is disabled", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(policyFacts(["staff"]));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/employees", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "staff module disabled" });
    expect(mockPrisma.employee.findMany).not.toHaveBeenCalled();
  });

  it("404s on GET for a non-member without reading employees", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/employees", headers });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.employee.findMany).not.toHaveBeenCalled();
  });

  it("404s on POST for a non-member without writing employees", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/employees", headers,
      payload: { name: "Ann" },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.employee.create).not.toHaveBeenCalled();
  });

  it("404s on PUT for a non-member without writing employees", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/employees/e1", headers, payload: { name: "Ann" },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.employee.update).not.toHaveBeenCalled();
  });

  it("404s on DELETE for a non-member without count or delete", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/employees/e1", headers });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.employee.delete).not.toHaveBeenCalled();
  });
});

describe("services isolation", () => {
  it("404s on GET for a non-member without reading services", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/services", headers });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.service.findMany).not.toHaveBeenCalled();
  });

  it("404s on POST for a non-member without writing services", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/services", headers,
      payload: { name: "Cut", durationMinutes: 30 },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.service.create).not.toHaveBeenCalled();
  });

  it("404s on PUT for a non-member without writing services", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/services/s1", headers,
      payload: { durationMinutes: 30 },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.service.update).not.toHaveBeenCalled();
  });

  it("404s on DELETE for a non-member without count or delete", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/services/s1", headers });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.service.delete).not.toHaveBeenCalled();
  });
});

describe("employees routes", () => {
  it("requires a session", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/employees" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
  });

  it("creates an employee with a trimmed name and specialization", async () => {
    const created = { id: "e1", businessId: "b1", name: "Ann", specialization: "Master" };
    mockPrisma.employee.create.mockResolvedValue(created);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/employees", headers,
      payload: { name: "  Ann  ", specialization: "  Master  " },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ employee: { ...created, services: [] } });
    expect(mockPrisma.employee.create).toHaveBeenCalledWith({
      data: { businessId: "b1", name: "Ann", specialization: "Master" },
    });
  });

  it("400s on a blank name", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/employees", headers,
      payload: { name: "   " },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "name" });
    expect(mockPrisma.employee.create).not.toHaveBeenCalled();
  });

  it("lists employees scoped to the business", async () => {
    const rows = [{ id: "e1", name: "Ann", services: [{ serviceId: "s1" }] }];
    mockPrisma.employee.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/employees", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ employees: rows });
    expect(mockPrisma.employee.findMany).toHaveBeenCalledWith({
      where: { businessId: "b1" },
      take: 100,
      orderBy: { createdAt: "desc" },
      include: { services: { select: { serviceId: true } } },
    });
  });

  it("updates an employee scoped by id and businessId", async () => {
    const updated = { id: "e1", businessId: "b1", name: "Anna", specialization: "Senior" };
    mockPrisma.employee.update.mockResolvedValue(updated);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/employees/e1", headers,
      payload: { name: " Anna ", specialization: " Senior " },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ employee: { ...updated, services: [] } });
    expect(mockPrisma.employee.update).toHaveBeenCalledWith({
      where: { id: "e1", businessId: "b1" },
      data: { name: "Anna", specialization: "Senior" },
    });
  });

  it("404s when the employee update matches no row", async () => {
    mockPrisma.employee.update.mockRejectedValue(Object.assign(new Error("Record not found"), { code: "P2025" }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/employees/e1", headers, payload: { name: "Ann" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "employee not found" });
  });

  it("400s on an empty employee update", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/employees/e1", headers, payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("empty_update");
    expect(mockPrisma.employee.update).not.toHaveBeenCalled();
  });

  it("409s with in_use when appointments reference the employee", async () => {
    mockPrisma.appointment.count.mockResolvedValue(1);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/employees/e1", headers });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("in_use");
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({
      where: { businessId: "b1", employeeId: "e1" },
    });
    expect(mockPrisma.employee.delete).not.toHaveBeenCalled();
  });

  it("404s when the employee delete matches no row", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.employee.delete.mockRejectedValue(Object.assign(new Error("Record not found"), { code: "P2025" }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/employees/e1", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "employee not found" });
  });

  it("deletes an employee with no appointments", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.employee.delete.mockResolvedValue({ id: "e1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/employees/e1", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(mockPrisma.employee.delete).toHaveBeenCalledWith({
      where: { id: "e1", businessId: "b1" },
    });
  });
});

describe("employee serviceIds", () => {
  it("POST with serviceIds creates deduped links and echoes services", async () => {
    mockPrisma.service.findMany.mockResolvedValue([{ id: "s1" }]);
    mockPrisma.employee.create.mockResolvedValue({ id: "e1", name: "Anna", specialization: null });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/employees", headers,
      payload: { name: "Anna", serviceIds: ["s1", "s1"] },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.employeeService.createMany).toHaveBeenCalledWith({
      data: [{ businessId: "b1", employeeId: "e1", serviceId: "s1" }],
    });
    expect(res.json().employee.services).toEqual([{ serviceId: "s1" }]);
  });

  it("POST rejects a foreign serviceId before creating the employee", async () => {
    mockPrisma.service.findMany.mockResolvedValue([]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/employees", headers,
      payload: { name: "Anna", serviceIds: ["foreign"] },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ field: "serviceIds" });
    expect(mockPrisma.employee.create).not.toHaveBeenCalled();
  });

  it("POST rejects non-array serviceIds", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/employees", headers,
      payload: { name: "Anna", serviceIds: "s1" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "serviceIds" });
    expect(mockPrisma.employee.create).not.toHaveBeenCalled();
  });

  it("PUT with only serviceIds replaces links instead of empty_update", async () => {
    mockPrisma.service.findMany.mockResolvedValue([{ id: "s2" }]);
    mockPrisma.employee.update.mockResolvedValue({ id: "e1", name: "Anna" });
    mockPrisma.employeeService.findMany.mockResolvedValue([{ serviceId: "s2" }]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/employees/e1", headers,
      payload: { serviceIds: ["s2"] },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.employeeService.deleteMany).toHaveBeenCalledWith(
      { where: { businessId: "b1", employeeId: "e1" } },
    );
    expect(mockPrisma.employeeService.createMany).toHaveBeenCalledWith({
      data: [{ businessId: "b1", employeeId: "e1", serviceId: "s2" }],
    });
    expect(res.json().employee.services).toEqual([{ serviceId: "s2" }]);
  });

  it("PUT rejects a foreign serviceId before touching the employee", async () => {
    mockPrisma.service.findMany.mockResolvedValue([]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/employees/e1", headers,
      payload: { serviceIds: ["foreign"] },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ field: "serviceIds" });
    expect(mockPrisma.employee.update).not.toHaveBeenCalled();
    expect(mockPrisma.employeeService.deleteMany).not.toHaveBeenCalled();
  });
});

describe("services routes", () => {
  it("requires a session", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/services" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
  });

  it("creates a service with durationMinutes 30", async () => {
    const created = { id: "s1", businessId: "b1", name: "Cut", durationMinutes: 30 };
    mockPrisma.service.create.mockResolvedValue(created);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/services", headers,
      payload: { name: "  Cut  ", durationMinutes: 30 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ service: created });
    const data = mockPrisma.service.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({ businessId: "b1", name: "Cut", durationMinutes: 30 });
  });

  it.each([3, 601, 5.5, "30", null])("400s with invalid_duration on durationMinutes %s", async (durationMinutes) => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/services", headers,
      payload: { name: "Cut", durationMinutes },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_duration", field: "durationMinutes" });
    expect(mockPrisma.service.create).not.toHaveBeenCalled();
  });

  it.each([5, 600])("accepts boundary durationMinutes %s", async (durationMinutes) => {
    mockPrisma.service.create.mockResolvedValue({ id: "s1", durationMinutes });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/services", headers,
      payload: { name: "Cut", durationMinutes },
    });
    expect(res.statusCode).toBe(200);
  });

  it("400s on a blank service name", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/services", headers,
      payload: { name: " ", durationMinutes: 30 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "name" });
    expect(mockPrisma.service.create).not.toHaveBeenCalled();
  });

  it("lists services scoped to the business", async () => {
    const rows = [{ id: "s1", name: "Cut" }];
    mockPrisma.service.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/services", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ services: rows });
    expect(mockPrisma.service.findMany).toHaveBeenCalledWith({
      where: { businessId: "b1" },
      take: 100,
      orderBy: { createdAt: "desc" },
    });
  });

  it("updates a service scoped by id and businessId", async () => {
    const updated = { id: "s1", businessId: "b1", name: "Cut", durationMinutes: 45 };
    mockPrisma.service.update.mockResolvedValue(updated);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/services/s1", headers,
      payload: { name: " Cut ", durationMinutes: 45 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ service: updated });
    expect(mockPrisma.service.update).toHaveBeenCalledWith({
      where: { id: "s1", businessId: "b1" },
      data: { name: "Cut", durationMinutes: 45 },
    });
  });

  it("404s when the service update matches no row", async () => {
    mockPrisma.service.update.mockRejectedValue(Object.assign(new Error("Record not found"), { code: "P2025" }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/services/s1", headers, payload: { durationMinutes: 30 },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "service not found" });
  });

  it("400s with invalid_duration on a bad PUT duration", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/services/s1", headers,
      payload: { durationMinutes: 4 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_duration");
    expect(mockPrisma.service.update).not.toHaveBeenCalled();
  });

  it("400s on an empty service update", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/services/s1", headers, payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("empty_update");
    expect(mockPrisma.service.update).not.toHaveBeenCalled();
  });

  it("409s with in_use when appointments reference the service", async () => {
    mockPrisma.appointment.count.mockResolvedValue(1);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/services/s1", headers });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("in_use");
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({
      where: { businessId: "b1", serviceId: "s1" },
    });
    expect(mockPrisma.service.delete).not.toHaveBeenCalled();
  });

  it("404s when the service delete matches no row", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.service.delete.mockRejectedValue(Object.assign(new Error("Record not found"), { code: "P2025" }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/services/s1", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "service not found" });
  });

  it("deletes a service with no appointments", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.service.delete.mockResolvedValue({ id: "s1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/services/s1", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(mockPrisma.service.delete).toHaveBeenCalledWith({
      where: { id: "s1", businessId: "b1" },
    });
  });
});
