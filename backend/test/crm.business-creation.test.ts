import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { applyTemplate } from "../src/crm/core/services/apply-template.js";
import { cancelAppointment, type Actor } from "../src/crm/core/services/appointments.js";
import { allModuleKeys, defaultTemplateConfig, getTemplate } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

// Full 7-day industry config: validateConfig rejects partial workingHours.
const TEMPLATE_CONFIG = defaultTemplateConfig("beauty_salon");

// Real post-cleanup template defaults: beauty has no vehicles row at all.
const BEAUTY_MODULES = ["contacts", "staff", "services", "appointments", "journal"];

const { mockPrisma } = vi.hoisted(() => {
  const prisma = {
    business: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    businessMember: { create: vi.fn(), findFirst: vi.fn() },
    businessModule: { createMany: vi.fn() },
    businessTemplate: { create: vi.fn() },
    crmTemplate: { findUnique: vi.fn(), update: vi.fn() },
    crmTemplateVersion: { findUnique: vi.fn(), findFirst: vi.fn() },
    crmTemplateModule: { findMany: vi.fn() },
    industryModule: { findMany: vi.fn() },
    appointment: { count: vi.fn(), create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    appointmentStatus: { createMany: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    service: { createMany: vi.fn() },
    agent: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  };
  // tx = client in tests: Prisma's transactional guarantees are structural here.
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

// Published beauty template version with its module defaults.
function publishedVersion() {
  return {
    id: "v1",
    version: 1,
    lifecycle: "published",
    config: TEMPLATE_CONFIG,
    templateId: "t1",
    template: { id: "t1", key: "beauty", industryKey: "beauty_salon" },
  };
}

function entitledFacts() {
  return {
    industry: "beauty_salon",
    planId: "default",
    plan: { modules: allModuleKeys().map((moduleKey) => ({ moduleKey })) },
  };
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction is handled below
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.$transaction.mockClear();
  mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue(publishedVersion());
  mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(publishedVersion());
  mockPrisma.crmTemplateModule.findMany.mockResolvedValue(
    BEAUTY_MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
  );
  mockPrisma.business.findUnique.mockResolvedValue(entitledFacts());
  mockPrisma.industryModule.findMany.mockResolvedValue(BEAUTY_MODULES.map((moduleKey) => ({ moduleKey })));
  mockPrisma.business.create.mockResolvedValue({ id: "b1", name: "N" });
  mockPrisma.businessMember.create.mockResolvedValue({ id: "m1" });
  mockPrisma.businessModule.createMany.mockResolvedValue({ count: 6 });
  mockPrisma.businessTemplate.create.mockResolvedValue({ businessId: "b1", versionId: "v1" });
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("POST /api/businesses (template-based creation)", () => {
  it("creates the business transactionally from the published industry template", async () => {
    const legacyVersion = publishedVersion();
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue({
      ...legacyVersion,
      config: { ...legacyVersion.config, modules: { vehicles: true } },
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "My salon", industry: "beauty_salon", timezone: "Europe/Kyiv" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ business: { id: "b1", name: "N" } });

    // auto-resolved the latest published version for the industry
    expect(mockPrisma.crmTemplateVersion.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lifecycle: "published", template: { industryKey: "beauty_salon" } },
        orderBy: [{ createdAt: "desc" }, { version: "desc" }],
      }),
    );
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);

    const createData = mockPrisma.business.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(createData).toMatchObject({
      userId: "u1",
      industry: "beauty_salon",
      planId: "default",
      config: expect.objectContaining({ timezone: "Europe/Kyiv" }),
    });
    expect((createData.config as Record<string, unknown>).modules).toBeUndefined();
    // module rows come from the template defaults, not an inline list
    expect(createData).not.toHaveProperty("businessModules");

    expect(mockPrisma.businessMember.create).toHaveBeenCalledWith({
      data: { businessId: "b1", userId: "u1", role: "owner" },
    });
    expect(mockPrisma.businessModule.createMany).toHaveBeenCalledWith({
      data: BEAUTY_MODULES.map((moduleKey) => ({
        businessId: "b1",
        moduleKey,
        enabled: true,
      })),
    });
    expect(mockPrisma.businessTemplate.create).toHaveBeenCalledWith({
      data: { businessId: "b1", versionId: "v1" },
    });
  });

  it("migrates a legacy stored template config (per-day workingHours) to schedule on create", async () => {
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue({
      ...publishedVersion(),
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
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "Legacy salon", industry: "beauty_salon", timezone: "Europe/Kyiv" },
    });
    expect(res.statusCode).toBe(200);
    const config = mockPrisma.business.create.mock.calls[0][0].data.config as Record<string, unknown>;
    expect(config).not.toHaveProperty("workingHours");
    expect(config).toMatchObject({
      timezone: "Europe/Kyiv",
      schedule: {
        daysOff: ["sun"],
        hours: { openTime: "09:00", closeTime: "18:00" },
        dayOverrides: { sat: { openTime: "10:00", closeTime: "15:00" } },
        closedDates: [],
      },
    });
  });

  it("accepts an explicit templateVersionId", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(publishedVersion());
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "N", industry: "beauty_salon", timezone: "UTC", templateVersionId: "v1" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.crmTemplateVersion.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "v1" } }),
    );
    expect(mockPrisma.crmTemplateVersion.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.businessTemplate.create).toHaveBeenCalledWith({
      data: { businessId: "b1", versionId: "v1" },
    });
  });

  it("seeds AppointmentStatus rows when a business is created", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "My salon", industry: "beauty_salon", timezone: "Europe/Kyiv" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointmentStatus.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ businessId: "b1", key: "booked", kind: "active", isFinal: false }),
        expect.objectContaining({ businessId: "b1", key: "done", kind: "completed", isFinal: true }),
        expect.objectContaining({ businessId: "b1", key: "cancelled", kind: "cancelled", isFinal: true }),
      ]),
    });
  });

  it("seeds custom template statuses instead of hardcoded defaults", async () => {
    const customVersion = {
      ...publishedVersion(),
      config: {
        ...TEMPLATE_CONFIG,
        statuses: [
          { key: "booked", label: "Booked", kind: "active" },
          { key: "checked_in", label: "Checked In", kind: "active" },
          { key: "done", label: "Done", kind: "completed" },
        ],
      },
    };
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue(customVersion);
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(customVersion);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "My salon", industry: "beauty_salon", timezone: "Europe/Kyiv" },
    });
    expect(res.statusCode).toBe(200);
    const createData = mockPrisma.appointmentStatus.createMany.mock.calls.at(-1)?.[0].data as Array<{ key: string; kind: string; isFinal: boolean; sortOrder: number }>;
    expect(createData.map((s) => s.key)).toEqual(["booked", "checked_in", "done"]);
    expect(createData.map((s) => s.key)).not.toContain("cancelled");
    expect(createData.find((s) => s.key === "done")).toMatchObject({ kind: "completed", isFinal: true, sortOrder: 2 });
  });

  it("400s when no published template exists for the industry", async () => {
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "N", industry: "beauty_salon", timezone: "UTC" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "no_published_template" });
    expect(mockPrisma.business.create).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("400s an explicit version that is not published", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      ...publishedVersion(),
      lifecycle: "draft",
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "N", industry: "beauty_salon", timezone: "UTC", templateVersionId: "v1" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "no_published_template" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("400s an explicit version from another industry", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      ...publishedVersion(),
      template: { ...publishedVersion().template, industryKey: "auto_service" },
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "N", industry: "beauty_salon", timezone: "UTC", templateVersionId: "v1" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "no_published_template" });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("400s a template whose config fails validation before any write", async () => {
    mockPrisma.crmTemplateVersion.findFirst.mockResolvedValue({
      ...publishedVersion(),
      config: { ...TEMPLATE_CONFIG, statuses: [] },
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "N", industry: "beauty_salon", timezone: "UTC" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "empty_statuses" });
    expect(mockPrisma.business.create).not.toHaveBeenCalled();
  });

  it("runs in one $transaction and stops later writes when the owner member insert fails", async () => {
    mockPrisma.businessMember.create.mockRejectedValue(new Error("member insert failed"));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "N", industry: "beauty_salon", timezone: "UTC" },
    });
    expect(res.statusCode).toBe(500);
    // everything ran inside one $transaction; later writes never execute
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.businessModule.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
  });

  it("runs in one $transaction and stops later writes when the template seed fails", async () => {
    mockPrisma.crmTemplateModule.findMany.mockRejectedValue(new Error("seed failed"));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses", headers,
      payload: { name: "N", industry: "beauty_salon", timezone: "UTC" },
    });
    expect(res.statusCode).toBe(500);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
  });

  it("cancels via config fallback when AppointmentStatus table is empty", async () => {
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
          { key: "cancelled", label: "Cancelled", kind: "cancelled" },
        ],
      },
    });
    mockPrisma.appointment.findUnique.mockResolvedValue({ id: "ap1", businessId: "b1", status: "booked" });
    mockPrisma.appointment.update.mockResolvedValue({ id: "ap1", status: "cancelled" });

    const actor: Actor = { kind: "user", id: "u1" };
    const result = await cancelAppointment({ businessId: "b1", actor, id: "ap1" });
    expect(result.ok).toBe(true);
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: expect.objectContaining({ status: "cancelled", cancelledAt: expect.any(Date) }),
    });
  });
});

describe("applyTemplate", () => {
  it("copies module defaults and records the applied version without mutating the template", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(publishedVersion());
    await applyTemplate(mockPrisma as never, "b1", "v1");
    expect(mockPrisma.businessModule.createMany).toHaveBeenCalledWith({
      data: BEAUTY_MODULES.map((moduleKey) => ({
        businessId: "b1",
        moduleKey,
        enabled: true,
      })),
    });
    expect(mockPrisma.businessTemplate.create).toHaveBeenCalledWith({
      data: { businessId: "b1", versionId: "v1" },
    });
    expect(mockPrisma.crmTemplate.update).not.toHaveBeenCalled();
  });

  it("rejects an unpublished version", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      ...publishedVersion(),
      lifecycle: "draft",
    });
    await expect(applyTemplate(mockPrisma as never, "b1", "v1")).rejects.toThrow(/not published/);
    expect(mockPrisma.businessModule.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
  });

  it("reads module defaults by versionId", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(publishedVersion());
    await applyTemplate(mockPrisma as never, "b1", "v2");
    expect(mockPrisma.crmTemplateModule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { versionId: "v2" } }),
    );
    expect(mockPrisma.crmTemplateModule.findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { templateId: expect.anything() } }),
    );
  });

  it("rejects a template from another industry", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      ...publishedVersion(),
      template: { ...publishedVersion().template, industryKey: "auto_service" },
    });
    await expect(applyTemplate(mockPrisma as never, "b1", "v1")).rejects.toThrow(/industry/);
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
  });

  it("rejects module defaults the plan does not entitle", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(publishedVersion());
    mockPrisma.crmTemplateModule.findMany.mockResolvedValue([
      { moduleKey: "contacts", enabled: true },
      { moduleKey: "journal", enabled: true },
    ]);
    // journal is industry-compatible but this plan does not entitle it
    mockPrisma.business.findUnique.mockResolvedValue({
      ...entitledFacts(),
      plan: { modules: [{ moduleKey: "contacts" }] },
    });
    mockPrisma.industryModule.findMany.mockResolvedValue(
      BEAUTY_MODULES.map((moduleKey) => ({ moduleKey })),
    );
    await expect(applyTemplate(mockPrisma as never, "b1", "v1")).rejects.toThrow(/entitled/);
    expect(mockPrisma.businessModule.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
  });

  it("rejects module defaults incompatible with the industry", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(publishedVersion());
    mockPrisma.crmTemplateModule.findMany.mockResolvedValue([{ moduleKey: "ghost", enabled: true }]);
    mockPrisma.industryModule.findMany.mockResolvedValue(BEAUTY_MODULES.map((moduleKey) => ({ moduleKey })));
    await expect(applyTemplate(mockPrisma as never, "b1", "v1")).rejects.toThrow(/compatible/);
    expect(mockPrisma.businessModule.createMany).not.toHaveBeenCalled();
  });

  it("seeds the industry default services for the business", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(publishedVersion());
    await applyTemplate(mockPrisma as never, "b1", "v1");
    expect(mockPrisma.service.createMany).toHaveBeenCalledWith({
      data: getTemplate("beauty_salon")!.services.map((s) => ({ businessId: "b1", ...s })),
    });
  });

  it("seeds the auto_service service catalog", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      ...publishedVersion(),
      template: { ...publishedVersion().template, industryKey: "auto_service" },
    });
    mockPrisma.business.findUnique.mockResolvedValue({ ...entitledFacts(), industry: "auto_service" });
    await applyTemplate(mockPrisma as never, "b1", "v1");
    expect(getTemplate("auto_service")!.services).toHaveLength(34);
    expect(new Set(getTemplate("auto_service")!.services.map((s) => s.name)).size).toBe(34);
    expect(getTemplate("auto_service")!.services[0]).toEqual({ name: "Computer diagnostics", durationMinutes: 60 });
    expect(getTemplate("auto_service")!.services).toContainEqual({ name: "Engine repair", durationMinutes: 240 });
    expect(getTemplate("auto_service")!.services.at(-1)).toEqual({ name: "Bodywork repair", durationMinutes: 480 });
    expect(mockPrisma.service.createMany).toHaveBeenCalledWith({
      data: getTemplate("auto_service")!.services.map((s) => ({ businessId: "b1", ...s })),
    });
  });

  it("copies the version's stored module rows, not the template defaults", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue(publishedVersion());
    mockPrisma.crmTemplateModule.findMany.mockResolvedValue([
      { moduleKey: "contacts", enabled: true },
      { moduleKey: "journal", enabled: true },
    ]);
    await applyTemplate(mockPrisma as never, "b1", "v1");
    expect(mockPrisma.businessModule.createMany).toHaveBeenCalledWith({
      data: [
        { businessId: "b1", moduleKey: "contacts", enabled: true },
        { businessId: "b1", moduleKey: "journal", enabled: true },
      ],
    });
    expect(mockPrisma.service.createMany).toHaveBeenCalledWith({
      data: getTemplate("beauty_salon")!.services.map((s) => ({ businessId: "b1", ...s })),
    });
  });

  it("rejects a business whose industry has no registered template", async () => {
    mockPrisma.crmTemplateVersion.findUnique.mockResolvedValue({
      ...publishedVersion(),
      template: { ...publishedVersion().template, industryKey: "spa" },
    });
    mockPrisma.business.findUnique.mockResolvedValue({ ...entitledFacts(), industry: "spa" });
    await expect(applyTemplate(mockPrisma as never, "b1", "v1")).rejects.toThrow(/unknown template/);
    expect(mockPrisma.businessModule.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.businessTemplate.create).not.toHaveBeenCalled();
  });
});
