import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { adminRoutes } from "../src/admin/index.js";
import { INDUSTRY_TEMPLATES } from "../src/crm/settings/industry-templates.js";

const SECRET = "test-secret";
const ADMIN_TOKEN = "admin-secret-token";
const cfg = { sessionSecret: SECRET, adminToken: ADMIN_TOKEN } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    crmTemplate: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    crmTemplateVersion: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    business: { update: vi.fn(), findUnique: vi.fn() },
    businessTemplate: { create: vi.fn() },
    businessModule: { createMany: vi.fn() },
    crmModule: { findMany: vi.fn() },
    industry: { findMany: vi.fn() },
    crmPlan: { findMany: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

async function buildApp(configOverride?: Partial<Config>): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(adminRoutes, { config: { ...cfg, ...configOverride } });
  return app;
}

const apps: FastifyInstance[] = [];
const session = signSession({ userId: "u1" }, SECRET, 3600);
const adminHeaders = {
  cookie: `session=${session}`,
  authorization: `Bearer ${ADMIN_TOKEN}`,
};

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("platform admin guard", () => {
  it("403s an ordinary business user with a valid session but no admin token", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates",
      headers: { cookie: `session=${session}` },
      payload: { key: "spa", name: "Spa", industryKey: "beauty_salon" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "forbidden" });
    expect(mockPrisma.crmTemplate.create).not.toHaveBeenCalled();
  });

  it("403s a wrong admin token", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/admin/templates/t1/versions",
      headers: { ...adminHeaders, authorization: "Bearer wrong" },
    });
    expect(res.statusCode).toBe(403);
    expect(mockPrisma.crmTemplateVersion.findMany).not.toHaveBeenCalled();
  });

  it("403s everything when no admin token is configured", async () => {
    const app = await buildApp({ adminToken: "" });
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/admin/templates/t1/versions", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("POST /api/admin/templates", () => {
  it("creates a draft template with version 1 from the industry defaults", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue(null);
    mockPrisma.crmTemplate.create.mockResolvedValue({ id: "t1", key: "spa", name: "Spa", industryKey: "beauty_salon", lifecycle: "draft" });
    mockPrisma.crmTemplateVersion.create.mockResolvedValue({ id: "v1", templateId: "t1", version: 1 });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: { key: "spa", name: "Spa", industryKey: "beauty_salon" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplate.create).toHaveBeenCalledWith({
      data: { key: "spa", name: "Spa", industryKey: "beauty_salon", lifecycle: "draft" },
    });
    expect(mockPrisma.crmTemplateVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        templateId: "t1",
        version: 1,
        config: expect.objectContaining({
          statuses: expect.any(Array),
          modules: { vehicles: false },
        }),
      }),
    });
  });

  it("adds version 2 when the key already exists without touching the lifecycle", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1", key: "spa", lifecycle: "published" });
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue({ version: 1 });
    mockPrisma.crmTemplateVersion.create.mockResolvedValue({ id: "v2", templateId: "t1", version: 2 });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: { key: "spa", name: "Spa v2", industryKey: "beauty_salon", config: INDUSTRY_TEMPLATES.beauty_salon },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplateVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ templateId: "t1", version: 2 }),
    });
    expect(mockPrisma.crmTemplate.create).not.toHaveBeenCalled();
    expect(mockPrisma.crmTemplate.update).not.toHaveBeenCalled();
  });

  it("400s a missing key", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: { name: "No key", industryKey: "beauty_salon" },
    });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.crmTemplate.create).not.toHaveBeenCalled();
  });

  it("400s an unknown industry", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: { key: "x", name: "X", industryKey: "nonsense" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_industry" });
  });
});

describe("PATCH /api/admin/templates/:id/publish", () => {
  it("publishes a draft template", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1", lifecycle: "draft" });
    mockPrisma.crmTemplate.update.mockResolvedValue({ id: "t1", lifecycle: "published" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplate.update).toHaveBeenCalledWith({
      where: { id: "t1" }, data: { lifecycle: "published" },
    });
  });

  it("409s publishing an archived template", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1", lifecycle: "archived" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "invalid_transition" });
    expect(mockPrisma.crmTemplate.update).not.toHaveBeenCalled();
  });

  it("404s an unknown template", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/nope/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("PATCH /api/admin/templates/:id/archive", () => {
  it("archives a published template", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1", lifecycle: "published" });
    mockPrisma.crmTemplate.update.mockResolvedValue({ id: "t1", lifecycle: "archived" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/archive", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplate.update).toHaveBeenCalledWith({
      where: { id: "t1" }, data: { lifecycle: "archived" },
    });
  });

  it("409s archiving an already archived template", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1", lifecycle: "archived" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/archive", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(mockPrisma.crmTemplate.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/templates/:id/versions", () => {
  it("lists versions in ascending order", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1" });
    const rows = [{ id: "v1", version: 1 }, { id: "v2", version: 2 }];
    mockPrisma.crmTemplateVersion.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/admin/templates/t1/versions", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ versions: rows });
    expect(mockPrisma.crmTemplateVersion.findMany).toHaveBeenCalledWith({
      where: { templateId: "t1" }, orderBy: { version: "asc" },
    });
  });

  it("404s an unknown template", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/admin/templates/nope/versions", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("republish safety", () => {
  it("adding a new version leaves existing businesses untouched", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1", key: "spa", lifecycle: "published" });
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue({ version: 1 });
    mockPrisma.crmTemplateVersion.create.mockResolvedValue({ id: "v2", templateId: "t1", version: 2 });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: { key: "spa", name: "Spa", industryKey: "beauty_salon", config: INDUSTRY_TEMPLATES.beauty_salon },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
    expect(mockPrisma.businessModule.createMany).not.toHaveBeenCalled();
  });
});

describe("admin catalog reads", () => {
  it("GET /api/admin/modules lists the registry behind the guard", async () => {
    mockPrisma.crmModule.findMany.mockResolvedValue([{ key: "contacts", label: "Contacts" }]);
    const app = await buildApp();
    apps.push(app);
    const denied = await app.inject({ method: "GET", url: "/api/admin/modules" });
    expect(denied.statusCode).toBe(403);
    const res = await app.inject({ method: "GET", url: "/api/admin/modules", headers: adminHeaders });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ modules: [{ key: "contacts", label: "Contacts" }] });
  });

  it("GET /api/admin/industries and /plans list their tables", async () => {
    mockPrisma.industry.findMany.mockResolvedValue([{ key: "beauty_salon", name: "Beauty Salon" }]);
    mockPrisma.crmPlan.findMany.mockResolvedValue([{ key: "default", name: "Default" }]);
    const app = await buildApp();
    apps.push(app);
    const industries = await app.inject({ method: "GET", url: "/api/admin/industries", headers: adminHeaders });
    expect(industries.statusCode).toBe(200);
    expect(industries.json()).toEqual({ industries: [{ key: "beauty_salon", name: "Beauty Salon" }] });
    const plans = await app.inject({ method: "GET", url: "/api/admin/plans", headers: adminHeaders });
    expect(plans.statusCode).toBe(200);
    expect(plans.json()).toEqual({ plans: [{ key: "default", name: "Default" }] });
  });
});
