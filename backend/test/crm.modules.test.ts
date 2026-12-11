import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import {
  DEFAULT_PLAN_KEY,
  ModuleAccessDenied,
  evaluateModules,
  requireModuleAccess,
} from "../src/crm/services/policy.js";
import {
  type Actor,
  type PermissionProvider,
  MODULE_KEYS,
} from "../src/crm/services/authorization.js";
import type { BusinessContext } from "../src/crm/services/tenant-scope.js";
import { templateConfig, type BusinessConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => {
  const prisma = {
    businessMember: { findFirst: vi.fn(), create: vi.fn() },
    business: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    industryModule: { findMany: vi.fn() },
    crmModule: { findMany: vi.fn() },
    businessModule: { upsert: vi.fn(), createMany: vi.fn() },
    businessTemplate: { create: vi.fn() },
    crmTemplateVersion: { findUnique: vi.fn(), findFirst: vi.fn() },
    crmTemplateModule: { findMany: vi.fn() },
    vehicle: { findMany: vi.fn() },
    appointment: { count: vi.fn() },
  };
  prisma.$transaction = vi.fn(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));
  return { mockPrisma: prisma };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const token = signSession({ userId: "u1" }, SECRET, 3600);
const headers = { cookie: `session=${token}` };

const ctx: BusinessContext = { businessId: "b1", userId: "u1", role: "owner" };
const userActor: Actor = { kind: "user", id: "u1" };

function config(overrides: Partial<{ vehicles: boolean }> = {}): BusinessConfig {
  const base = templateConfig("auto_service", "UTC");
  return { ...base, modules: { vehicles: overrides.vehicles ?? true } };
}

function membership(businessConfig: BusinessConfig = config()) {
  return {
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "My garage", industry: "auto_service", config: businessConfig },
  };
}

/** All four policy inputs satisfied: compatible + entitled + activated. */
function facts(overrides: Record<string, unknown> = {}) {
  return {
    industry: "auto_service",
    planId: DEFAULT_PLAN_KEY,
    businessModules: MODULE_KEYS.map((moduleKey) => ({ moduleKey, enabled: true })),
    plan: { modules: MODULE_KEYS.map((moduleKey) => ({ moduleKey })) },
    ...overrides,
  };
}

const compatible = MODULE_KEYS.map((moduleKey) => ({ moduleKey }));
const allow: PermissionProvider = vi.fn(async () => true);
const deny: PermissionProvider = vi.fn(async () => false);

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction is reset below
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  (allow as ReturnType<typeof vi.fn>).mockClear();
  (deny as ReturnType<typeof vi.fn>).mockClear();
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
  mockPrisma.business.findUnique.mockResolvedValue(facts());
  mockPrisma.industryModule.findMany.mockResolvedValue(compatible);
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("evaluateModules — the four-check matrix", () => {
  it("allows when compatible + entitled + activated + permitted", async () => {
    const result = await evaluateModules(ctx, userActor, MODULE_KEYS, "read", allow);
    for (const key of MODULE_KEYS) {
      expect(result[key]).toEqual({ allowed: true, reason: "ok" });
    }
    expect(mockPrisma.business.findUnique).toHaveBeenCalledOnce();
    expect(mockPrisma.industryModule.findMany).toHaveBeenCalledOnce();
    expect(allow).toHaveBeenCalledWith(userActor, ctx, MODULE_KEYS[0], "read");
  });

  it("denies incompatible when the industry has no IndustryModule row", async () => {
    mockPrisma.industryModule.findMany.mockResolvedValue([{ moduleKey: "contacts" }]);
    const result = await evaluateModules(ctx, userActor, ["vehicles"], "read", allow);
    expect(result.vehicles).toEqual({ allowed: false, reason: "incompatible" });
    expect(allow).not.toHaveBeenCalled();
  });

  it("denies not_in_plan when the business has no plan", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(facts({ planId: null, plan: null }));
    const result = await evaluateModules(ctx, userActor, ["vehicles"], "read", allow);
    expect(result.vehicles).toEqual({ allowed: false, reason: "not_in_plan" });
    expect(allow).not.toHaveBeenCalled();
  });

  it("denies not_in_plan when the plan does not include the module", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(
      facts({ plan: { modules: [{ moduleKey: "contacts" }] } }),
    );
    const result = await evaluateModules(ctx, userActor, ["vehicles"], "read", allow);
    expect(result.vehicles).toEqual({ allowed: false, reason: "not_in_plan" });
  });

  it("denies disabled when the business has no BusinessModule row", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(
      facts({ businessModules: [{ moduleKey: "contacts", enabled: true }] }),
    );
    const result = await evaluateModules(ctx, userActor, ["vehicles"], "write", allow);
    expect(result.vehicles).toEqual({ allowed: false, reason: "disabled" });
    expect(allow).not.toHaveBeenCalled();
  });

  it("denies disabled when the BusinessModule row is turned off", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(
      facts({
        businessModules: MODULE_KEYS.map((moduleKey) => ({
          moduleKey, enabled: moduleKey !== "vehicles",
        })),
      }),
    );
    const result = await evaluateModules(ctx, userActor, ["vehicles"], "read", allow);
    expect(result.vehicles).toEqual({ allowed: false, reason: "disabled" });
  });

  it("denies forbidden when the permission provider refuses", async () => {
    const result = await evaluateModules(ctx, userActor, ["vehicles"], "write", deny);
    expect(result.vehicles).toEqual({ allowed: false, reason: "forbidden" });
    expect(deny).toHaveBeenCalledWith(userActor, ctx, "vehicles", "write");
  });

  it("reports incompatible before consulting the permission provider", async () => {
    mockPrisma.industryModule.findMany.mockResolvedValue([]);
    const result = await evaluateModules(ctx, userActor, ["vehicles"], "read", deny);
    expect(result.vehicles?.reason).toBe("incompatible");
    expect(deny).not.toHaveBeenCalled();
  });

  it("denies a business row that no longer exists", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(null);
    const result = await evaluateModules(ctx, userActor, ["vehicles"], "read", allow);
    expect(result.vehicles).toEqual({ allowed: false, reason: "incompatible" });
  });
});

describe("requireModuleAccess", () => {
  it("resolves when access is granted", async () => {
    await expect(
      requireModuleAccess(ctx, userActor, "vehicles", "read", allow),
    ).resolves.toBeUndefined();
  });

  it("throws ModuleAccessDenied carrying the reason", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(
      facts({
        businessModules: MODULE_KEYS.map((moduleKey) => ({
          moduleKey, enabled: moduleKey !== "vehicles",
        })),
      }),
    );
    await expect(
      requireModuleAccess(ctx, userActor, "vehicles", "write", allow),
    ).rejects.toBeInstanceOf(ModuleAccessDenied);
    await expect(
      requireModuleAccess(ctx, userActor, "vehicles", "write", allow),
    ).rejects.toMatchObject({ reason: "disabled" });
  });
});

describe("agent actors go through the injected provider, not the member role", () => {
  const agentCtx: BusinessContext = { businessId: "b1", userId: "a1", role: "owner" };
  const agent: Actor = { kind: "agent", id: "a1" };

  it("grants an agent when the provider allows, regardless of ctx.role", async () => {
    const result = await evaluateModules(agentCtx, agent, ["vehicles"], "read", allow);
    expect(result.vehicles).toEqual({ allowed: true, reason: "ok" });
    expect(allow).toHaveBeenCalledWith(agent, agentCtx, "vehicles", "read");
  });

  it("denies an agent forbidden when the provider refuses, despite an owner role", async () => {
    const result = await evaluateModules(agentCtx, agent, ["vehicles"], "read", deny);
    expect(result.vehicles).toEqual({ allowed: false, reason: "forbidden" });
  });

  it("denies agents by default until Task 9 supplies AgentPermission", async () => {
    const result = await evaluateModules(agentCtx, agent, ["vehicles"], "read");
    expect(result.vehicles).toEqual({ allowed: false, reason: "forbidden" });
  });
});

describe("GET /api/businesses/:businessId/modules", () => {
  const registry = [
    { key: "contacts", label: "Contacts", sortOrder: 0 },
    { key: "vehicles", label: "Vehicles", sortOrder: 5 },
  ];

  it("requires a session", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/modules" });
    expect(res.statusCode).toBe(401);
    expect(mockPrisma.businessMember.findFirst).not.toHaveBeenCalled();
  });

  it("404s for a non-member before reading the registry", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/modules", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.crmModule.findMany).not.toHaveBeenCalled();
  });

  it("lists registry modules with label, allowed and reason in one facts load", async () => {
    mockPrisma.crmModule.findMany.mockResolvedValue(registry);
    mockPrisma.business.findUnique.mockResolvedValue(
      facts({
        businessModules: MODULE_KEYS.map((moduleKey) => ({
          moduleKey, enabled: moduleKey !== "vehicles",
        })),
      }),
    );
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/modules", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      modules: [
        { key: "contacts", label: "Contacts", allowed: true, reason: "ok" },
        { key: "vehicles", label: "Vehicles", allowed: false, reason: "disabled" },
      ],
    });
    expect(mockPrisma.business.findUnique).toHaveBeenCalledOnce();
    expect(mockPrisma.industryModule.findMany).toHaveBeenCalledOnce();
    expect(mockPrisma.crmModule.findMany).toHaveBeenCalledWith({ orderBy: { sortOrder: "asc" } });
  });
});

describe("vehicles routes read the registry, not the config mirror", () => {
  it("denies even when the config mirror claims the module is on", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config({ vehicles: true })));
    mockPrisma.business.findUnique.mockResolvedValue(
      facts({
        businessModules: MODULE_KEYS.map((moduleKey) => ({
          moduleKey, enabled: moduleKey !== "vehicles",
        })),
      }),
    );
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/vehicles", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "vehicles module disabled" });
    expect(mockPrisma.vehicle.findMany).not.toHaveBeenCalled();
  });

  it("allows even when the config mirror claims the module is off", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config({ vehicles: false })));
    mockPrisma.vehicle.findMany.mockResolvedValue([]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/vehicles", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ vehicles: [] });
  });

  it("keeps answering the current 404 body for every deny reason", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(facts({ planId: null, plan: null }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/vehicles/v1", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "vehicles module disabled" });
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
  });

  it("propagates non-policy failures as 500", async () => {
    mockPrisma.business.findUnique.mockRejectedValue(new Error("database unavailable"));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/vehicles", headers });
    expect(res.statusCode).toBe(500);
  });
});

describe("the legacy config mirror stays in sync on write", () => {
  const put = (app: FastifyInstance, businessConfig: BusinessConfig) =>
    app.inject({
      method: "PUT", url: "/api/businesses/b1/config", headers, payload: { config: businessConfig },
    });

  it("upserts the BusinessModule row when config.modules.vehicles flips", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config({ vehicles: false })));
    mockPrisma.business.update.mockResolvedValue({ id: "b1" });
    const app = await buildApp();
    apps.push(app);
    const next = config({ vehicles: true });
    const res = await put(app, next);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.businessModule.upsert).toHaveBeenCalledWith({
      where: { businessId_moduleKey: { businessId: "b1", moduleKey: "vehicles" } },
      create: { businessId: "b1", moduleKey: "vehicles", enabled: true },
      update: { enabled: true },
    });
  });

  it("does not touch the registry when config.modules.vehicles is unchanged", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config({ vehicles: true })));
    mockPrisma.business.update.mockResolvedValue({ id: "b1" });
    const app = await buildApp();
    apps.push(app);
    const res = await put(app, config({ vehicles: true }));
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.businessModule.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.business.update).toHaveBeenCalledOnce();
  });
});

describe("POST /api/businesses seeds the entitlement", () => {
  it("creates the business on the default plan with one row per working module", async () => {
    mockPrisma.business.create.mockResolvedValue({ id: "b1", name: "My salon" });
    // the beauty template: the default plan and one BusinessModule row per
    // working module come from the template defaults now, not an inline list
    mockPrisma.business.findUnique.mockResolvedValue({
      industry: "beauty_salon", planId: DEFAULT_PLAN_KEY,
      plan: { modules: MODULE_KEYS.map((moduleKey) => ({ moduleKey })) },
    });
    const version = {
      id: "v1", version: 1, templateId: "t1",
      config: templateConfig("beauty_salon", "UTC"),
      template: { id: "t1", industryKey: "beauty_salon", lifecycle: "published" },
    };
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue(version);
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(version);
    mockPrisma.crmTemplateModule.findMany.mockResolvedValue(
      MODULE_KEYS.map((moduleKey) => ({ moduleKey, enabled: moduleKey !== "vehicles" })),
    );
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "My salon", industry: "beauty_salon", timezone: "UTC" },
    });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.business.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.planId).toBe(DEFAULT_PLAN_KEY);
    expect(data).not.toHaveProperty("businessModules");
    const rows = mockPrisma.businessModule.createMany.mock.calls[0][0].data as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(MODULE_KEYS.length);
    expect(rows.find((row) => row.moduleKey === "vehicles")).toEqual({
      businessId: "b1", moduleKey: "vehicles", enabled: false,
    });
    expect(rows.find((row) => row.moduleKey === "contacts")).toEqual({
      businessId: "b1", moduleKey: "contacts", enabled: true,
    });
    expect(mockPrisma.businessTemplate.create).toHaveBeenCalledWith({
      data: { businessId: "b1", versionId: "v1" },
    });
  });
});
