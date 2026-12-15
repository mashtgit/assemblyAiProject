import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { templateConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    business: { findUnique: vi.fn() },
    industryModule: { findMany: vi.fn() },
    contact: { findFirst: vi.fn() },
    vehicle: { findFirst: vi.fn(), findUnique: vi.fn() },
    appointment: { findFirst: vi.fn() },
    repairOrder: { create: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

const MODULES = ["contacts", "staff", "services", "appointments", "journal", "vehicles", "treatments", "repair_orders"];
function policyFacts() {
  return {
    industry: "auto_service",
    planId: "default",
    businessModules: MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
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

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
  mockPrisma.business.findUnique.mockResolvedValue(policyFacts());
  mockPrisma.industryModule.findMany.mockResolvedValue(MODULES.map((moduleKey) => ({ moduleKey })));
  mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
  mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1", contactId: "c1" });
  mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v1", contactId: "c1" });
  mockPrisma.appointment.findFirst.mockResolvedValue(null);
  mockPrisma.repairOrder.create.mockResolvedValue({ id: "ro1" });
  mockPrisma.repairOrder.findUnique.mockResolvedValue({ id: "ro1", contactId: "c1", vehicleId: "v1" });
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

function post(app: FastifyInstance, payload: unknown) {
  return app.inject({
    method: "POST", url: "/api/businesses/b1/repair-orders", headers,
    payload,
  });
}

function put(app: FastifyInstance, id: string, payload: unknown) {
  return app.inject({
    method: "PUT", url: `/api/businesses/b1/repair-orders/${id}`, headers,
    payload,
  });
}

describe("POST /api/businesses/:businessId/repair-orders", () => {
  it("400s when the vehicle belongs to a different contact", async () => {
    mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v2", contactId: "c2" });
    mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v2", contactId: "c2" });
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, { contactId: "c1", vehicleId: "v2", number: "RO-001" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "vehicle does not belong to contact",
      code: "vehicle_contact_mismatch",
      field: "vehicleId",
    });
    expect(mockPrisma.repairOrder.create).not.toHaveBeenCalled();
  });

  it("creates a repair order when vehicle belongs to the contact", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, { contactId: "c1", vehicleId: "v1", number: "RO-001" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.repairOrder.create).toHaveBeenCalledWith({
      data: { businessId: "b1", contactId: "c1", vehicleId: "v1", number: "RO-001", status: "open", complaint: null, workSummary: null, appointmentId: null },
    });
  });
});

describe("PUT /api/businesses/:businessId/repair-orders/:id", () => {
  it("400s when updating only vehicleId to a vehicle owned by another contact", async () => {
    mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v2", contactId: "c2" });
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, "ro1", { vehicleId: "v2" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: "vehicle does not belong to contact",
      code: "vehicle_contact_mismatch",
      field: "vehicleId",
    });
    expect(mockPrisma.repairOrder.update).not.toHaveBeenCalled();
  });

  it("400s when updating only contactId to a contact that does not own the vehicle", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue({ id: "c2" });
    mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v1", contactId: "c1" });
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, "ro1", { contactId: "c2" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: "vehicle does not belong to contact",
      code: "vehicle_contact_mismatch",
      field: "vehicleId",
    });
    expect(mockPrisma.repairOrder.update).not.toHaveBeenCalled();
  });
});
