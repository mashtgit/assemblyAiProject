import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { adminRoutes } from "../src/admin/index.js";
import { crmRoutes } from "../src/crm/index.js";

const SECRET = "test-secret";
const ADMIN_TOKEN = "admin-secret-token";
const cfg = { sessionSecret: SECRET, adminToken: ADMIN_TOKEN } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    crmTemplate: { findMany: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

async function buildCrmApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: cfg });
  return app;
}

async function buildAdminApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(adminRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const session = signSession({ userId: "u1" }, SECRET, 3600);
const adminHeaders = { authorization: `Bearer ${ADMIN_TOKEN}` };

const TEMPLATE_CONFIG = { statuses: [{ key: "booked", label: "Booked", kind: "active" }] };

const publishedRow = {
  id: "t1",
  key: "spa",
  name: "Spa",
  industryKey: "beauty_salon",
  lifecycle: "published",
  versions: [
    {
      id: "v2",
      version: 2,
      lifecycle: "published",
      config: TEMPLATE_CONFIG,
      modules: [{ moduleKey: "contacts", enabled: true }],
    },
  ],
};

const draftRow = {
  id: "t2",
  key: "garage",
  name: "Garage",
  industryKey: "auto_service",
  lifecycle: "draft",
  versions: [
    { id: "v1", version: 1, lifecycle: "draft", config: TEMPLATE_CONFIG, modules: [] },
  ],
};

beforeEach(() => {
  mockPrisma.crmTemplate.findMany.mockReset();
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("GET /api/templates", () => {
  it("requires a session", async () => {
    const app = await buildCrmApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/templates" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthorized" });
    expect(mockPrisma.crmTemplate.findMany).not.toHaveBeenCalled();
  });

  it("lists only published templates with their latest version", async () => {
    mockPrisma.crmTemplate.findMany.mockResolvedValue([publishedRow]);
    const app = await buildCrmApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET",
      url: "/api/templates",
      headers: { cookie: `session=${session}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      templates: [
        {
          id: "t1",
          key: "spa",
          name: "Spa",
          industryKey: "beauty_salon",
          version: 2,
          versionId: "v2",
        },
      ],
    });
    expect(mockPrisma.crmTemplate.findMany).toHaveBeenCalledWith({
      where: { versions: { some: { lifecycle: "published" } } },
      orderBy: { createdAt: "asc" },
      include: {
        versions: {
          where: { lifecycle: "published" },
          orderBy: [{ version: "desc" }, { createdAt: "desc" }],
          take: 1,
        },
      },
    });
  });

  it("does not expose a draft version of a published template", async () => {
    // The query asks for published versions only, so a draft sibling of the
    // latest version never reaches the customer.
    mockPrisma.crmTemplate.findMany.mockResolvedValue([
      { ...publishedRow, versions: [publishedRow.versions[0]] },
    ]);
    const app = await buildCrmApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET",
      url: "/api/templates",
      headers: { cookie: `session=${session}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().templates[0]).toMatchObject({ version: 2, versionId: "v2" });
    expect(mockPrisma.crmTemplate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          versions: expect.objectContaining({ where: { lifecycle: "published" } }),
        }),
      }),
    );
  });

  it("keeps templates with only draft versions out of the customer list", async () => {
    mockPrisma.crmTemplate.findMany.mockResolvedValue([]);
    const app = await buildCrmApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET",
      url: "/api/templates",
      headers: { cookie: `session=${session}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ templates: [] });
    expect(mockPrisma.crmTemplate.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { versions: { some: { lifecycle: "published" } } } }),
    );
  });
});

describe("GET /api/admin/templates", () => {
  it("403s a request without a valid admin token", async () => {
    const app = await buildAdminApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/templates",
      headers: { authorization: "Bearer wrong" },
    });
    expect(res.statusCode).toBe(403);
    expect(mockPrisma.crmTemplate.findMany).not.toHaveBeenCalled();
  });

  it("lists every template with lifecycle and latest version", async () => {
    mockPrisma.crmTemplate.findMany.mockResolvedValue([publishedRow, draftRow]);
    const app = await buildAdminApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/admin/templates", headers: adminHeaders });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      templates: [
        {
          id: "t1",
          key: "spa",
          name: "Spa",
          industryKey: "beauty_salon",
          lifecycle: "published",
          version: 2,
          versionId: "v2",
          versions: [
            {
              id: "v2",
              version: 2,
              lifecycle: "published",
              config: TEMPLATE_CONFIG,
              modules: [{ moduleKey: "contacts", enabled: true }],
            },
          ],
        },
        {
          id: "t2",
          key: "garage",
          name: "Garage",
          industryKey: "auto_service",
          lifecycle: "draft",
          version: 1,
          versionId: "v1",
          versions: [
            { id: "v1", version: 1, lifecycle: "draft", config: TEMPLATE_CONFIG, modules: [] },
          ],
        },
      ],
    });
    expect(mockPrisma.crmTemplate.findMany).toHaveBeenCalledWith({
      orderBy: { createdAt: "asc" },
      include: { versions: { orderBy: { version: "desc" }, include: { modules: true } } },
    });
  });
});
