import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { allModuleKeys, templateConfig, type BusinessConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => {
  const businessMember = { findFirst: vi.fn(), create: vi.fn() };
  const business = { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), findUnique: vi.fn(), delete: vi.fn() };
  const agent = { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() };
  const appointment = { count: vi.fn(), deleteMany: vi.fn() };
  const prisma = {
    businessMember, business, agent, appointment,
    repairOrder: { deleteMany: vi.fn() },
    vehicle: { deleteMany: vi.fn() },
    crmTemplateVersion: { findUnique: vi.fn(), findFirst: vi.fn() },
    crmTemplateModule: { findMany: vi.fn() },
    businessModule: { createMany: vi.fn() },
    businessTemplate: { create: vi.fn() },
    industryModule: { findMany: vi.fn() },
    appointmentStatus: { createMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    service: { createMany: vi.fn() },
  };
  prisma.$transaction = vi.fn(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));
  return { mockPrisma: prisma };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

async function buildApp(configOverride?: Partial<Config>): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: { ...cfg, ...configOverride } });
  return app;
}

const apps: FastifyInstance[] = [];
const token = signSession({ userId: "u1" }, SECRET, 3600);

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction is reset below
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.$transaction.mockClear();
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("GET /api/businesses", () => {
  it("requires a session", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
  });

  it("lists only businesses the user is a member of", async () => {
    const rows = [{ id: "b1", name: "My salon" }];
    mockPrisma.business.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/businesses", headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ businesses: rows });
    expect(mockPrisma.business.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { members: { some: { userId: "u1" } } },
      orderBy: { createdAt: "asc" },
    }));
  });

  it("normalizes a legacy per-day workingHours config to the schedule shape", async () => {
    mockPrisma.business.findMany.mockResolvedValue([{
      id: "b1",
      name: "Legacy salon",
      config: {
        timezone: "UTC",
        statuses: [{ key: "booked", label: "Booked", kind: "active" }],
        workingHours: {
          mon: [{ start: "09:00", end: "18:00" }],
          tue: [], wed: [], thu: [], fri: [], sat: [], sun: [],
        },
      },
    }]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/businesses", headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    const business = (res.json() as { businesses: { config: Record<string, unknown> }[] }).businesses[0];
    expect(business.config).not.toHaveProperty("workingHours");
    expect(business.config.schedule).toEqual({
      daysOff: ["tue", "wed", "thu", "fri", "sat", "sun"],
      hours: { openTime: "09:00", closeTime: "18:00" },
      dayOverrides: {},
      closedDates: [],
    });
  });
});

describe("POST /api/businesses", () => {
  it("creates the business and an owner membership with the industry template config", async () => {
    mockPrisma.business.create.mockResolvedValue({ id: "b1", name: "My salon" });
    // Real post-cleanup beauty template defaults: no vehicles row at all.
    const BEAUTY_MODULES = ["contacts", "staff", "services", "appointments", "journal"];
    const version = {
      id: "v1", version: 1, templateId: "t1", lifecycle: "published",
      config: templateConfig("beauty_salon", "UTC"),
      template: { id: "t1", industryKey: "beauty_salon" },
    };
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue(version);
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(version);
    mockPrisma.business.findUnique.mockResolvedValue({
      industry: "beauty_salon", planId: "default",
      plan: { modules: allModuleKeys().map((moduleKey) => ({ moduleKey })) },
    });
    mockPrisma.crmTemplateModule.findMany.mockResolvedValue(
      BEAUTY_MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
    );
    mockPrisma.industryModule.findMany.mockResolvedValue(BEAUTY_MODULES.map((moduleKey) => ({ moduleKey })));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers: { cookie: `session=${token}` },
      payload: { name: "My salon", industry: "beauty_salon", timezone: "Europe/Kyiv" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.business.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ industry: "beauty_salon" }),
    }));
    const data = mockPrisma.business.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.config).toMatchObject({ timezone: "Europe/Kyiv", statuses: expect.any(Array) });
    expect((data.config as { statuses: unknown[] }).statuses).toHaveLength(3);
    expect(mockPrisma.businessMember.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ role: "owner", userId: "u1", businessId: "b1" }),
    }));
    expect(mockPrisma.businessTemplate.create).toHaveBeenCalledWith({
      data: { businessId: "b1", versionId: "v1" },
    });
  });

  it("400s on an unknown industry", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers: { cookie: `session=${token}` },
      payload: { name: "My restaurant", industry: "restaurant" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_industry");
    expect(mockPrisma.business.create).not.toHaveBeenCalled();
  });

  it("400s on an invalid timezone", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers: { cookie: `session=${token}` },
      payload: { name: "My salon", industry: "beauty_salon", timezone: "Mars/Olympus" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_timezone");
    expect(mockPrisma.business.create).not.toHaveBeenCalled();
  });
});

describe("PUT /api/businesses/:businessId", () => {
  it("404s when the user is not a member", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1", headers: { cookie: `session=${token}` },
      payload: { name: "New name" },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });

  it("updates the business for a member", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue({
      businessId: "b1", userId: "u1", role: "owner", business: { id: "b1" },
    });
    mockPrisma.business.update.mockResolvedValue({ id: "b1", name: "New name" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1", headers: { cookie: `session=${token}` },
      payload: { name: "New name" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.business.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "b1" }, data: expect.objectContaining({ name: "New name" }),
    }));
  });

  it("400s on an empty update", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue({
      businessId: "b1", userId: "u1", role: "owner", business: { id: "b1" },
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1", headers: { cookie: `session=${token}` },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("empty_update");
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });
});

describe("PUT /api/businesses/:businessId/config", () => {
  const validConfig = (): BusinessConfig => templateConfig("beauty_salon", "Europe/Kyiv");
  const membership = (config: BusinessConfig) => ({
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "My salon", industry: "beauty_salon", config },
  });
  const put = (app: FastifyInstance, config: unknown) =>
    app.inject({
      method: "PUT", url: "/api/businesses/b1/config", headers: { cookie: `session=${token}` },
      payload: { config },
    });

  it("404s for a non-member before any write or count", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, validConfig());
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });

  it("saves a valid config", async () => {
    const config = validConfig();
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    mockPrisma.business.update.mockResolvedValue({ id: "b1", config });
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, config);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.business.update).toHaveBeenCalledWith({
      where: { id: "b1" }, data: { config },
    });
  });

  it("syncs AppointmentStatus table when business config statuses change", async () => {
    const currentConfig = validConfig();
    const newConfig = {
      ...currentConfig,
      statuses: [
        { key: "booked", label: "Booked", kind: "active" },
        { key: "arrived", label: "Arrived", kind: "active" },
        { key: "done", label: "Done", kind: "completed" },
      ],
    };
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(currentConfig));
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.business.update.mockResolvedValue({ id: "b1", config: newConfig });
    mockPrisma.appointmentStatus.deleteMany.mockResolvedValue({ count: 2 });
    mockPrisma.appointmentStatus.upsert.mockResolvedValue({ id: "s1", key: "booked" });
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, newConfig);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointmentStatus.deleteMany).toHaveBeenCalledWith({
      where: { businessId: "b1", key: { notIn: ["booked", "arrived", "done"] } },
    });
    expect(mockPrisma.appointmentStatus.upsert).toHaveBeenCalledTimes(3);
    const upsertCalls = mockPrisma.appointmentStatus.upsert.mock.calls.map((c) => c[0]);
    expect(upsertCalls.find((c) => c.where.businessId_key.key === "done")).toMatchObject({
      update: { isFinal: true, sortOrder: 2 },
      create: { isFinal: true, sortOrder: 2 },
    });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("400s on an invalid status kind", async () => {
    const config = validConfig();
    (config.statuses[0] as { kind: string }).kind = "super";
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, config);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_status_kind");
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });

  it("400s on empty statuses", async () => {
    const config = validConfig();
    config.statuses = [];
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, config);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("empty_statuses");
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });

  it("400s on a duplicate status key", async () => {
    const config = validConfig();
    config.statuses[1].key = "booked";
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, config);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("duplicate_status_key");
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });

  it("400s on an invalid timezone", async () => {
    const config = validConfig();
    config.timezone = "Mars/Olympus";
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, config);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_timezone");
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });

  it("409s when a removed status still has appointments", async () => {
    const config = validConfig();
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    mockPrisma.appointment.count.mockResolvedValue(1);
    const next = { ...config, statuses: config.statuses.filter((s) => s.key !== "done") };
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, next);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("status_in_use");
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({
      where: { businessId: "b1", status: "done" },
    });
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });

  it("allows removing a status with no appointments", async () => {
    const config = validConfig();
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.business.update.mockResolvedValue({ id: "b1" });
    const next = { ...config, statuses: config.statuses.filter((s) => s.key !== "done") };
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, next);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({
      where: { businessId: "b1", status: "done" },
    });
  });

  it("400s on invalid working hours", async () => {
    const config = validConfig();
    config.schedule.hours.closeTime = "09:00";
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, config);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_working_hours");
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
  });

  it("keeps makes and unknown keys for an auto_service business", async () => {
    const config = {
      ...templateConfig("auto_service", "Europe/Kyiv"),
      customKey: "kept",
    } as BusinessConfig & Record<string, unknown>;
    mockPrisma.businessMember.findFirst.mockResolvedValue({
      businessId: "b1", userId: "u1", role: "owner",
      business: { id: "b1", name: "Garage", industry: "auto_service", config },
    });
    mockPrisma.business.update.mockResolvedValue({ id: "b1", config });
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, config);
    expect(res.statusCode).toBe(200);
    const stored = mockPrisma.business.update.mock.calls[0][0].data.config as Record<string, unknown>;
    expect(stored.makes).toEqual((templateConfig("auto_service", "Europe/Kyiv") as { makes?: string[] }).makes);
    expect(stored.customKey).toBe("kept");
  });
});

describe("GET /api/businesses/:businessId/agents", () => {
  const membership = () => ({
    businessId: "b1", userId: "u1", role: "owner", business: { id: "b1" },
  });

  it("404s for a non-member before reading agents", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/businesses/b1/agents", headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.agent.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.agent.count).not.toHaveBeenCalled();
  });

  it("returns business agents and this user's unassigned count", async () => {
    const agents = [{ id: "a1", businessId: "b1" }];
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
    mockPrisma.agent.findMany.mockResolvedValue(agents);
    mockPrisma.agent.count.mockResolvedValue(2);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/businesses/b1/agents", headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ agents, unassignedCount: 2 });
    expect(mockPrisma.agent.findMany).toHaveBeenCalledWith({ where: { businessId: "b1" } });
    expect(mockPrisma.agent.count).toHaveBeenCalledWith({ where: { businessId: null, userId: "u1" } });
  });
});

describe("POST /api/businesses/:businessId/agents/:agentId/assign", () => {
  const membership = () => ({
    businessId: "b1", userId: "u1", role: "owner", business: { id: "b1" },
  });
  const assign = (app: FastifyInstance, payload: unknown) =>
    app.inject({
      method: "POST", url: "/api/businesses/b1/agents/a1/assign",
      headers: { cookie: `session=${token}` }, payload,
    });

  it("404s for a non-member before touching the agent", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await assign(app, { assign: true });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.agent.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("404s when the agent belongs to another user", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
    mockPrisma.agent.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await assign(app, { assign: true });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.agent.findFirst).toHaveBeenCalledWith({ where: { id: "a1", userId: "u1" } });
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("assigns an owned agent to the business", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", userId: "u1" });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", businessId: "b1" });
    const app = await buildApp();
    apps.push(app);
    const res = await assign(app, { assign: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(mockPrisma.agent.update).toHaveBeenCalledWith({
      where: { id: "a1" }, data: { businessId: "b1" },
    });
  });

  it("unassigns an owned agent when assign is false", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", userId: "u1" });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", businessId: null });
    const app = await buildApp();
    apps.push(app);
    const res = await assign(app, { assign: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(mockPrisma.agent.update).toHaveBeenCalledWith({
      where: { id: "a1" }, data: { businessId: null },
    });
  });

  it("400s when assign is not a boolean", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
    const app = await buildApp();
    apps.push(app);
    const res = await assign(app, { assign: "yes" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "assign" });
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("404s when the update matches no row", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", userId: "u1" });
    mockPrisma.agent.update.mockRejectedValue(Object.assign(new Error("Record not found"), { code: "P2025" }));
    const app = await buildApp();
    apps.push(app);
    const res = await assign(app, { assign: true });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "agent not found" });
  });

  it("rethrows non-P2025 update errors", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", userId: "u1" });
    mockPrisma.agent.update.mockRejectedValue(new Error("database unavailable"));
    const app = await buildApp();
    apps.push(app);
    const res = await assign(app, { assign: true });
    expect(res.statusCode).toBe(500);
  });
});

describe("DELETE /api/businesses/:businessId", () => {
  const membership = () => ({
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "My salon", industry: "beauty_salon", config: templateConfig("beauty_salon", "UTC") },
  });
  const autoMembership = () => ({
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "Garage", industry: "auto_service", config: templateConfig("auto_service", "UTC") },
  });
  const del = (app: FastifyInstance) =>
    app.inject({ method: "DELETE", url: "/api/businesses/b1", headers: { cookie: `session=${token}` } });
  const callOrder = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0];

  it("owner deletes a beauty business with no template cleanup rows", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
    mockPrisma.business.delete.mockResolvedValue({ id: "b1" });
    const app = await buildApp();
    apps.push(app);
    const res = await del(app);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.repairOrder.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.vehicle.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.deleteMany).toHaveBeenCalledWith({ where: { businessId: "b1" } });
    expect(mockPrisma.agent.updateMany).toHaveBeenCalledWith({
      where: { businessId: "b1" },
      data: { businessId: null },
    });
    expect(mockPrisma.business.delete).toHaveBeenCalledWith({ where: { id: "b1" } });
  });

  it("owner deletes an auto business in FK-safe order via template hooks", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(autoMembership());
    mockPrisma.business.delete.mockResolvedValue({ id: "b1" });
    const app = await buildApp();
    apps.push(app);
    const res = await del(app);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.repairOrder.deleteMany).toHaveBeenCalledWith({ where: { businessId: "b1" } });
    expect(mockPrisma.vehicle.deleteMany).toHaveBeenCalledWith({ where: { businessId: "b1" } });
    const repairOrder = callOrder(mockPrisma.repairOrder.deleteMany);
    const appointment = callOrder(mockPrisma.appointment.deleteMany);
    const vehicle = callOrder(mockPrisma.vehicle.deleteMany);
    const agent = callOrder(mockPrisma.agent.updateMany);
    const business = callOrder(mockPrisma.business.delete);
    expect(repairOrder).toBeLessThan(appointment);
    expect(appointment).toBeLessThan(vehicle);
    expect(vehicle).toBeLessThan(agent);
    expect(agent).toBeLessThan(business);
  });

  it("404s for a non-owner member and never deletes", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue({ ...membership(), role: "member" });
    const app = await buildApp();
    apps.push(app);
    const res = await del(app);
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.business.delete).not.toHaveBeenCalled();
  });

  it("404s for a non-member", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await del(app);
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.business.delete).not.toHaveBeenCalled();
  });
});
