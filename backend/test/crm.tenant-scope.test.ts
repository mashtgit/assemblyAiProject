import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { assertSameBusiness, type BusinessContext, type ScopedEntity } from "../src/crm/core/services/tenant-scope.js";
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
    employeeService: { findUnique: vi.fn() },
    service: { findFirst: vi.fn() },
    vehicle: { findFirst: vi.fn(), create: vi.fn() },
    appointment: { count: vi.fn(), create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    appointmentStatus: { findMany: vi.fn(), findFirst: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
// createAppointment serializes slot check+insert in a transaction (advisory lock).
Object.assign(mockPrisma, {
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
  $executeRaw: vi.fn(async () => 1),
  $executeRawUnsafe: vi.fn(async () => 1),
});

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const token = signSession({ userId: "u1" }, SECRET, 3600);
const headers = { cookie: `session=${token}` };
const startsAt = "2026-12-10T10:00:00.000Z";
const endsAt = "2026-12-10T11:00:00.000Z";

const ctx: BusinessContext = { businessId: "b1", userId: "u1", role: "owner" };

function membership() {
  return {
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "My salon", industry: "beauty_salon", config: templateConfig("beauty_salon", "UTC") },
  };
}

function autoMembership() {
  return {
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "Garage", industry: "auto_service", config: templateConfig("auto_service", "UTC") },
  };
}

function apptBody(overrides: Record<string, unknown> = {}) {
  return { contactId: "c1", employeeId: "e1", status: "booked", startsAt, endsAt, ...overrides };
}

function stubRefs() {
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
  // module policy: compatible + entitled + activated, so reference checks stay reachable
  const modules = ["contacts", "staff", "services", "appointments", "journal", "vehicles"];
  mockPrisma.business.findUnique.mockResolvedValue({
    industry: "auto_service",
    planId: "default",
    businessModules: modules.map((moduleKey) => ({ moduleKey, enabled: true })),
    plan: { modules: modules.map((moduleKey) => ({ moduleKey })) },
  });
  mockPrisma.industryModule.findMany.mockResolvedValue(modules.map((moduleKey) => ({ moduleKey })));
  mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
  mockPrisma.employee.findFirst.mockResolvedValue({ id: "e1" });
  mockPrisma.employeeService.findUnique.mockResolvedValue({ id: "es1" });
  mockPrisma.service.findFirst.mockResolvedValue({ id: "s1" });
  mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1" });
  mockPrisma.appointment.count.mockResolvedValue(0);
  mockPrisma.appointment.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "ap1", ...data }));
  mockPrisma.appointmentStatus.findMany.mockResolvedValue([
    { key: "booked", kind: "active", isFinal: false },
    { key: "done", kind: "completed", isFinal: true },
    { key: "cancelled", kind: "cancelled", isFinal: true },
  ]);
  mockPrisma.appointmentStatus.findFirst.mockResolvedValue({ isFinal: false });
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction/$executeRaw are fns on the root mock
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("assertSameBusiness", () => {
  it.each<ScopedEntity>(["contact", "employee", "service", "appointment"])(
    "scopes the %s lookup to the context business and allows a same-business row",
    async (entity) => {
      mockPrisma[entity].findFirst.mockResolvedValue({ id: "x1" });
      await expect(assertSameBusiness(ctx, entity, "x1")).resolves.toBe(true);
      expect(mockPrisma[entity].findFirst).toHaveBeenCalledWith({ where: { id: "x1", businessId: "b1" } });
    },
  );

  it("denies a row that belongs to another business (businessId in the where clause)", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    await expect(assertSameBusiness(ctx, "contact", "foreign-c")).resolves.toBe(false);
    expect(mockPrisma.contact.findFirst).toHaveBeenCalledWith({ where: { id: "foreign-c", businessId: "b1" } });
  });

  it("denies a missing row", async () => {
    mockPrisma.employee.findFirst.mockResolvedValue(null);
    await expect(assertSameBusiness(ctx, "employee", "ghost")).resolves.toBe(false);
  });

  it.each<[string | null | undefined]>([[null], [undefined]])(
    "allows an unassigned reference (%s) without a query",
    async (id) => {
      await expect(assertSameBusiness(ctx, "employee", id)).resolves.toBe(true);
      expect(mockPrisma.employee.findFirst).not.toHaveBeenCalled();
    },
  );
});

describe("cross-business references are denied by the shared scope", () => {
  it("denies reading another business's records before any data access", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b2/contacts", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    { entity: "contact", field: "contactId", override: { contactId: "foreign-c" }, notFound: "contact_not_found" },
    { entity: "employee", field: "employeeId", override: { employeeId: "foreign-e" }, notFound: "employee_not_found" },
    { entity: "service", field: "serviceId", override: { serviceId: "foreign-s" }, notFound: "service_not_found" },
  ])("appointment create referencing another business's $entity is denied", async ({ entity, field, override, notFound }) => {
    stubRefs();
    mockPrisma[entity as ScopedEntity].findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/appointments", headers, payload: apptBody(override) });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: notFound, field });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("appointment create referencing another business's vehicle is denied (auto)", async () => {
    stubRefs();
    mockPrisma.businessMember.findFirst.mockResolvedValue(autoMembership());
    mockPrisma.vehicle.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/appointments", headers,
      payload: apptBody({ vehicleId: "foreign-v" }),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "vehicle_not_found", field: "vehicleId" });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("appointment update switching to another business's contact is denied", async () => {
    stubRefs();
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    mockPrisma.appointment.findUnique.mockResolvedValue({
      id: "ap1", businessId: "b1", contactId: "c1", employeeId: "e1", serviceId: null, vehicleId: null,
      status: "booked", startsAt: new Date(startsAt), endsAt: new Date(endsAt),
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/appointments/ap1", headers, payload: { contactId: "foreign-c" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "contact_not_found", field: "contactId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("vehicle create referencing another business's contact is denied", async () => {
    stubRefs();
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/vehicles", headers,
      payload: { contactId: "foreign-c", make: "Toyota", model: "Corolla", fuel: "Gasoline" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "contact_not_found", field: "contactId" });
    expect(mockPrisma.vehicle.create).not.toHaveBeenCalled();
  });

  it("allows a same-business reference end to end", async () => {
    stubRefs();
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/businesses/b1/appointments", headers, payload: apptBody({ serviceId: "s1" }) });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.create).toHaveBeenCalledOnce();
  });
});
