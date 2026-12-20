import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { adminRoutes } from "../src/admin/index.js";
import { defaultTemplateConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const ADMIN_TOKEN = "admin-secret-token";
const cfg = { sessionSecret: SECRET, adminToken: ADMIN_TOKEN } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => {
  const prisma = {
    crmTemplate: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    crmTemplateVersion: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    crmTemplateModule: { createMany: vi.fn(), findMany: vi.fn() },
    business: { update: vi.fn(), findUnique: vi.fn() },
    businessTemplate: { create: vi.fn() },
    businessModule: { createMany: vi.fn() },
    crmModule: { findMany: vi.fn() },
    industryModule: { findMany: vi.fn() },
    planModule: { findMany: vi.fn() },
    industry: { findMany: vi.fn() },
    crmPlan: { findMany: vi.fn() },
  };
  // tx = client in tests: Prisma's transactional guarantees are structural here.
  prisma.$transaction = vi.fn(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));
  return { mockPrisma: prisma };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

const CRM_MODULES = [
  { key: "contacts", sortOrder: 10 },
  { key: "staff", sortOrder: 20 },
  { key: "services", sortOrder: 30 },
  { key: "appointments", sortOrder: 40 },
  { key: "journal", sortOrder: 50 },
  { key: "vehicles", sortOrder: 70 },
  { key: "repair_orders", sortOrder: 80 },
];

const BEAUTY_MODULES = ["contacts", "staff", "services", "appointments", "journal"];

const TEMPLATE_CONFIG = defaultTemplateConfig("beauty_salon");

/** Registry facts behind deriveTemplateModules / validateTemplateModules. */
function mockRegistry(
  compatible: string[] = BEAUTY_MODULES,
  entitled: string[] = [...BEAUTY_MODULES, "vehicles", "repair_orders"],
): void {
  mockPrisma.crmModule.findMany.mockResolvedValue(CRM_MODULES);
  mockPrisma.industryModule.findMany.mockResolvedValue(compatible.map((moduleKey) => ({ moduleKey })));
  mockPrisma.planModule.findMany.mockResolvedValue(entitled.map((moduleKey) => ({ moduleKey })));
}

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
    if (typeof model !== "object") continue; // $transaction is handled below
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.$transaction.mockClear();
  mockRegistry();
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
    mockPrisma.crmTemplate.create.mockResolvedValue({ id: "t1", key: "spa", name: "Spa", industryKey: "beauty_salon" });
    mockPrisma.crmTemplateVersion.create.mockResolvedValue({ id: "v1", templateId: "t1", version: 1, lifecycle: "draft" });
    mockPrisma.crmTemplateModule.createMany.mockResolvedValue({ count: 6 });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: { key: "spa", name: "Spa", industryKey: "beauty_salon" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplate.create).toHaveBeenCalledWith({
      data: { key: "spa", name: "Spa", industryKey: "beauty_salon" },
    });
    expect(mockPrisma.crmTemplateVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        templateId: "t1",
        version: 1,
        lifecycle: "draft",
        config: expect.objectContaining({ statuses: expect.any(Array) }),
      }),
    });
    // Defaults come from industry x default plan, and every row is version-scoped.
    expect(mockPrisma.crmTemplateModule.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ versionId: "v1", moduleKey: "contacts", enabled: true }),
        expect.objectContaining({ versionId: "v1", moduleKey: "journal", enabled: true }),
      ]),
    });
    expect(mockPrisma.crmTemplateModule.createMany.mock.calls[0][0].data).toHaveLength(5);
  });

  it("409s a duplicate template key instead of appending a version", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1", key: "spa" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: { key: "spa", name: "Spa 2", industryKey: "beauty_salon" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "template_key_exists" });
    expect(mockPrisma.crmTemplateVersion.create).not.toHaveBeenCalled();
    expect(mockPrisma.crmTemplate.create).not.toHaveBeenCalled();
  });

  it("409s when a concurrent create with the same key commits first (P2002)", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue(null);
    mockPrisma.crmTemplate.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: { key: "spa", name: "Spa", industryKey: "beauty_salon" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "template_key_exists", field: "key" });
  });

  it("400s a module set that is incompatible with the industry", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: {
        key: "spa", name: "Spa", industryKey: "beauty_salon",
        modules: [{ moduleKey: "vehicles", enabled: true }],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "module_incompatible", field: "vehicles" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("400s a module row whose enabled is not a boolean", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: {
        key: "spa", name: "Spa", industryKey: "beauty_salon",
        modules: [
          { moduleKey: "contacts", enabled: true },
          { moduleKey: "staff", enabled: "false" },
        ],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_template_module" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("400s a config that carries the legacy modules mirror", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: {
        key: "spa", name: "Spa", industryKey: "beauty_salon",
        config: { ...TEMPLATE_CONFIG, modules: {} },
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "legacy_modules" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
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

  it("400s an auto template whose makes are duplicated", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates", headers: adminHeaders,
      payload: {
        key: "garage", name: "Garage", industryKey: "auto_service",
        config: { ...defaultTemplateConfig("auto_service"), makes: ["Toyota", " toyota "] },
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "duplicate_make", field: "makes" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/templates/:id/versions", () => {
  function seededTemplate() {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({
      id: "t1", key: "spa", name: "Spa", industryKey: "beauty_salon",
    });
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue({
      id: "v1", templateId: "t1", version: 1, config: TEMPLATE_CONFIG,
      modules: [
        { moduleKey: "contacts", enabled: true },
        { moduleKey: "journal", enabled: true },
      ],
    });
    mockPrisma.crmTemplateVersion.create.mockResolvedValue({
      id: "v2", templateId: "t1", version: 2, lifecycle: "draft",
    });
    mockPrisma.crmTemplateModule.createMany.mockResolvedValue({ count: 2 });
  }

  it("creates a draft version with copied config and module defaults", async () => {
    seededTemplate();
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates/t1/versions", headers: adminHeaders, payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplateVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        templateId: "t1",
        version: 2,
        lifecycle: "draft",
        config: TEMPLATE_CONFIG,
      }),
    });
    expect(mockPrisma.crmTemplateModule.createMany).toHaveBeenCalledWith({
      data: [
        { moduleKey: "contacts", enabled: true, versionId: "v2" },
        { moduleKey: "journal", enabled: true, versionId: "v2" },
      ],
    });
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
  });

  it("copies a legacy per-day workingHours config as the schedule shape", async () => {
    seededTemplate();
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue({
      id: "v1", templateId: "t1", version: 1,
      config: {
        statuses: TEMPLATE_CONFIG.statuses,
        workingHours: {
          mon: [{ start: "09:00", end: "18:00" }],
          tue: [{ start: "09:00", end: "18:00" }],
          wed: [{ start: "09:00", end: "18:00" }],
          thu: [{ start: "09:00", end: "18:00" }],
          fri: [{ start: "09:00", end: "18:00" }],
          sat: [{ start: "10:00", end: "15:00" }],
          sun: [],
        },
      },
      modules: [{ moduleKey: "contacts", enabled: true }],
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates/t1/versions", headers: adminHeaders, payload: {},
    });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.crmTemplateVersion.create.mock.calls[0][0].data as { config: Record<string, unknown> };
    expect(data.config).not.toHaveProperty("workingHours");
    expect(data.config.schedule).toMatchObject({
      daysOff: ["sun"],
      hours: { openTime: "09:00", closeTime: "18:00" },
      dayOverrides: { sat: { openTime: "10:00", closeTime: "15:00" } },
    });
  });

  it("400s a submitted module set that is incompatible with the industry", async () => {
    seededTemplate();
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates/t1/versions", headers: adminHeaders,
      payload: { modules: [{ moduleKey: "vehicles", enabled: true }] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "module_incompatible", field: "vehicles" });
    expect(mockPrisma.crmTemplateVersion.create).not.toHaveBeenCalled();
  });

  it("404s an unknown template", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates/nope/versions", headers: adminHeaders, payload: {},
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.crmTemplateVersion.create).not.toHaveBeenCalled();
  });

  it("400s a template whose industry is not registered", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({
      id: "t1", key: "spa", name: "Spa", industryKey: "nonsense",
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates/t1/versions", headers: adminHeaders, payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_industry", field: "industryKey" });
    expect(mockPrisma.crmTemplateVersion.create).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/templates/:id/versions/:versionId/publish", () => {
  function draftVersion(overrides: Record<string, unknown> = {}) {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      id: "v2", templateId: "t1", version: 2, lifecycle: "draft", config: TEMPLATE_CONFIG,
      template: { id: "t1", key: "spa", industryKey: "beauty_salon" },
      modules: BEAUTY_MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
      ...overrides,
    });
    mockPrisma.crmTemplateVersion.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.crmTemplateVersion.update.mockResolvedValue({ id: "v2", lifecycle: "published" });
  }

  it("publishes a draft version", async () => {
    draftVersion();
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v2/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplateVersion.updateMany).toHaveBeenCalledWith({
      where: { id: "v2", lifecycle: "draft" }, data: { lifecycle: "published" },
    });
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("409s when a concurrent archive wins the publish race", async () => {
    draftVersion();
    // The version was archived after our read: the conditional write matches nothing.
    mockPrisma.crmTemplateVersion.updateMany.mockResolvedValue({ count: 0 });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v2/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "invalid_transition" });
  });

  it("409s publishing a version that is not a draft", async () => {
    draftVersion({ lifecycle: "published" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v2/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "invalid_transition" });
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("refuses to publish a draft with an incompatible module", async () => {
    draftVersion({ modules: [{ moduleKey: "vehicles", enabled: true }] });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v2/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "template_validation_failed" });
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("refuses to publish a draft whose config is invalid", async () => {
    draftVersion({ config: { statuses: [] } });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v2/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "template_validation_failed" });
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("404s an unknown version", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/nope/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("404s a version that belongs to another template", async () => {
    draftVersion({ templateId: "other" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v2/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("refuses to publish a draft whose stored makes are invalid", async () => {
    draftVersion({
      template: { id: "t1", key: "garage", industryKey: "auto_service" },
      config: { ...defaultTemplateConfig("auto_service"), makes: [""] },
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v2/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "template_validation_failed" });
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("refuses to publish a version whose industry is not registered", async () => {
    draftVersion({ template: { id: "t1", key: "spa", industryKey: "nonsense" } });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v2/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "template_validation_failed", field: "industryKey" });
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/templates/:id/versions/:versionId/archive", () => {
  it("archives a published version", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      id: "v1", templateId: "t1", version: 1, lifecycle: "published",
    });
    mockPrisma.crmTemplateVersion.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.crmTemplateVersion.update.mockResolvedValue({ id: "v1", lifecycle: "archived" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v1/archive", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplateVersion.updateMany).toHaveBeenCalledWith({
      where: { id: "v1", lifecycle: { not: "archived" } }, data: { lifecycle: "archived" },
    });
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("409s when a concurrent archive already won", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      id: "v1", templateId: "t1", version: 1, lifecycle: "published",
    });
    mockPrisma.crmTemplateVersion.updateMany.mockResolvedValue({ count: 0 });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v1/archive", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "invalid_transition" });
  });

  it("409s archiving an already archived version", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      id: "v1", templateId: "t1", version: 1, lifecycle: "archived",
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/v1/archive", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "invalid_transition" });
    expect(mockPrisma.crmTemplateVersion.update).not.toHaveBeenCalled();
  });

  it("404s an unknown version", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/versions/nope/archive", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("retired template-level transitions", () => {
  it("404s the old PATCH /:id/publish route", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/publish", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.crmTemplate.update).not.toHaveBeenCalled();
  });

  it("404s the old PATCH /:id/archive route", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PATCH", url: "/api/admin/templates/t1/archive", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.crmTemplate.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/templates/:id/versions", () => {
  it("lists versions in ascending order with their module defaults", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({ id: "t1" });
    const rows = [
      { id: "v1", version: 1, lifecycle: "published", modules: [{ moduleKey: "contacts", enabled: true }] },
      { id: "v2", version: 2, lifecycle: "draft", modules: [{ moduleKey: "contacts", enabled: true }] },
    ];
    mockPrisma.crmTemplateVersion.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/admin/templates/t1/versions", headers: adminHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ versions: rows });
    expect(mockPrisma.crmTemplateVersion.findMany).toHaveBeenCalledWith({
      where: { templateId: "t1" }, orderBy: { version: "asc" }, include: { modules: true },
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
  it("adding a new draft version leaves existing businesses untouched", async () => {
    mockPrisma.crmTemplate.findUnique.mockResolvedValue({
      id: "t1", key: "spa", industryKey: "beauty_salon",
    });
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue({
      id: "v1", templateId: "t1", version: 1, config: TEMPLATE_CONFIG, lifecycle: "published",
      modules: BEAUTY_MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
    });
    mockPrisma.crmTemplateVersion.create.mockResolvedValue({ id: "v2", templateId: "t1", version: 2 });
    mockPrisma.crmTemplateModule.createMany.mockResolvedValue({ count: 6 });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/admin/templates/t1/versions", headers: adminHeaders, payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.business.update).not.toHaveBeenCalled();
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
    expect(mockPrisma.businessModule.createMany).not.toHaveBeenCalled();
    // The new version starts as a draft: publishing is a separate, validated action.
    expect(mockPrisma.crmTemplateVersion.create.mock.calls[0][0].data.lifecycle).toBe("draft");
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
