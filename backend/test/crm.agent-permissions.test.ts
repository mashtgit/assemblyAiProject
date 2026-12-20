import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { agentsRoutes } from "../src/routes/agents.routes.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => {
  const agentPermission = { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() };
  return {
    mockPrisma: {
      agent: { findFirst: vi.fn() },
      agentPermission,
      $transaction: vi.fn(async (fn: (tx: { agentPermission: typeof agentPermission }) => Promise<unknown>) =>
        fn({ agentPermission })),
    },
  };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(agentsRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const headers = { cookie: `session=${signSession({ userId: "u1" }, SECRET, 3600)}` };

beforeEach(() => {
  mockPrisma.agent.findFirst.mockReset().mockResolvedValue({ id: "a1" });
  mockPrisma.agentPermission.findMany.mockReset().mockResolvedValue([]);
  mockPrisma.agentPermission.deleteMany.mockReset().mockResolvedValue({ count: 0 });
  mockPrisma.agentPermission.createMany.mockReset().mockResolvedValue({ count: 0 });
  mockPrisma.$transaction.mockClear();
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("GET /api/agents/:id/permissions", () => {
  it("returns the granted tool actions for the owner", async () => {
    mockPrisma.agentPermission.findMany.mockResolvedValue([
      { action: "list_contacts" }, { action: "create_contact" },
    ]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/agents/a1/permissions", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ actions: ["list_contacts", "create_contact"] });
    expect(mockPrisma.agentPermission.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { agentId: "a1" },
    }));
  });

  it("404s for a non-owner without reading grants", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/agents/a1/permissions", headers });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.agentPermission.findMany).not.toHaveBeenCalled();
  });
});

describe("PUT /api/agents/:id/permissions", () => {
  it("replaces the whole grant set (deduped) inside one transaction", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1/permissions", headers,
      payload: { actions: ["list_contacts", "create_contact", "list_contacts"] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ actions: ["list_contacts", "create_contact"] });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.agentPermission.deleteMany).toHaveBeenCalledWith({ where: { agentId: "a1" } });
    expect(mockPrisma.agentPermission.createMany).toHaveBeenCalledWith({
      data: [
        { agentId: "a1", action: "list_contacts" },
        { agentId: "a1", action: "create_contact" },
      ],
    });
  });

  it("revokes every tool on an empty list without creating rows", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1/permissions", headers, payload: { actions: [] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ actions: [] });
    expect(mockPrisma.agentPermission.deleteMany).toHaveBeenCalledWith({ where: { agentId: "a1" } });
    expect(mockPrisma.agentPermission.createMany).not.toHaveBeenCalled();
  });

  it("400s on an unknown tool without touching grants", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1/permissions", headers, payload: { actions: ["drop_tables"] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("unknown_tool");
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("accepts get_vehicle and update_vehicle grants", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1/permissions", headers,
      payload: { actions: ["get_vehicle", "update_vehicle"] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ actions: ["get_vehicle", "update_vehicle"] });
    expect(mockPrisma.agentPermission.createMany).toHaveBeenCalledWith({
      data: [
        { agentId: "a1", action: "get_vehicle" },
        { agentId: "a1", action: "update_vehicle" },
      ],
    });
  });

  it("404s for a non-owner without touching grants", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1/permissions", headers, payload: { actions: ["list_contacts"] },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});
