import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerErrorMapping } from "../src/error-mapping.js";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { MODULE_KEYS } from "../src/crm/core/services/authorization.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    contact: { delete: vi.fn() },
    appointment: { count: vi.fn() },
    business: { findUnique: vi.fn() },
    industryModule: { findMany: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

// Module policy: compatible + entitled + activated, so the gated delete stays reachable.
const MODULES = MODULE_KEYS.map((key) => key);
function stubPolicy() {
  mockPrisma.business.findUnique.mockResolvedValue({
    industry: "beauty_salon",
    planId: "default",
    businessModules: MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
    plan: { modules: MODULES.map((moduleKey) => ({ moduleKey })) },
  });
  mockPrisma.industryModule.findMany.mockResolvedValue(MODULES.map((moduleKey) => ({ moduleKey })));
}

const apps: FastifyInstance[] = [];
const headers = { cookie: `session=${signSession({ userId: "u1" }, SECRET, 3600)}` };
const membership = {
  businessId: "b1", userId: "u1", role: "owner",
  business: { id: "b1", name: "S", industry: "beauty_salon", config: {} },
};

afterEach(async () => { while (apps.length) await apps.pop()?.close(); });

async function bare(): Promise<FastifyInstance> {
  const app = Fastify();
  registerErrorMapping(app);
  return app;
}

describe("registerErrorMapping", () => {
  it("maps Prisma P2003 to 409 in_use", async () => {
    const app = await bare();
    apps.push(app);
    app.get("/boom", async () => { throw { code: "P2003" }; });
    const res = await app.inject({ method: "GET", url: "/boom" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "in use", code: "in_use" });
  });

  it("leaves other errors on their own status", async () => {
    const app = await bare();
    apps.push(app);
    app.get("/missing", async () => {
      throw Object.assign(new Error("nope"), { statusCode: 404 });
    });
    const res = await app.inject({ method: "GET", url: "/missing" });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe("nope");
  });

  it("turns a restrict-violating contact delete into 409", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
    stubPolicy();
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.contact.delete.mockRejectedValue({ code: "P2003" });
    const app = Fastify();
    registerErrorMapping(app);
    await app.register(cookie);
    await app.register(crmRoutes, { config: cfg });
    apps.push(app);
    const res = await app.inject({
      method: "DELETE", url: "/api/businesses/b1/contacts/c1", headers,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "in use", code: "in_use" });
  });
});
