import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { MODULE_KEYS } from "../src/crm/core/services/authorization.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => {
  const businessMember = { findFirst: vi.fn() };
  const contact = { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() };
  const appointment = { count: vi.fn() };
  const business = { findUnique: vi.fn() };
  const industryModule = { findMany: vi.fn() };
  return { mockPrisma: { businessMember, contact, appointment, business, industryModule } };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

// Module policy: compatible + entitled + activated, so gated routes stay reachable.
const MODULES = MODULE_KEYS.map((key) => key);
function policyFacts(disabled: string[] = []) {
  return {
    industry: "beauty_salon",
    planId: "default",
    businessModules: MODULES.map((moduleKey) => ({ moduleKey, enabled: !disabled.includes(moduleKey) })),
    plan: { modules: MODULES.map((moduleKey) => ({ moduleKey })) },
  };
}
function stubPolicy() {
  mockPrisma.business.findUnique.mockResolvedValue(policyFacts());
  mockPrisma.industryModule.findMany.mockResolvedValue(MODULES.map((moduleKey) => ({ moduleKey })));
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
  business: { id: "b1", name: "My salon", industry: "beauty_salon", config: {} },
};

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
  stubPolicy();
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("contacts isolation", () => {
  it("404s on GET when the contacts module is disabled", async () => {
    mockPrisma.business.findUnique.mockResolvedValue(policyFacts(["contacts"]));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/contacts", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "contacts module disabled" });
    expect(mockPrisma.contact.findMany).not.toHaveBeenCalled();
  });

  it("still answers business not found for a non-member before the module check", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/contacts", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.business.findUnique).not.toHaveBeenCalled();
  });

  it("404s on GET for a non-member without reading contacts", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/contacts", headers });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.contact.findMany).not.toHaveBeenCalled();
  });

  it("404s on POST for a non-member without writing contacts", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/contacts", headers,
      payload: { name: "Ann", phone: "+14143386255" },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.contact.create).not.toHaveBeenCalled();
  });

  it("404s on PUT for a non-member without writing contacts", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/contacts/c1", headers, payload: { name: "Ann" },
    });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.contact.update).not.toHaveBeenCalled();
  });

  it("404s on DELETE for a non-member without count or delete", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/contacts/c1", headers });
    expect(res.statusCode).toBe(404);
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.contact.delete).not.toHaveBeenCalled();
  });
});

describe("POST /api/businesses/:businessId/contacts", () => {
  it("creates a contact with a normalized phone for a member", async () => {
    const created = { id: "c1", businessId: "b1", name: "Ann", firstName: "Ann", lastName: null, phone: "+14143386255", note: "VIP" };
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    mockPrisma.contact.create.mockResolvedValue(created);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/contacts", headers,
      payload: { firstName: "  Ann  ", phone: "+1 (414) 338-6255", note: "VIP" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ contact: created });
    expect(mockPrisma.contact.findFirst).toHaveBeenCalledWith({
      where: { businessId: "b1", phone: "+14143386255" },
    });
    expect(mockPrisma.contact.create).toHaveBeenCalledWith({
      data: { businessId: "b1", name: "Ann", firstName: "Ann", lastName: null, phone: "+14143386255", note: "VIP" },
    });
  });

  it("400s when firstName is missing", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/contacts", headers,
      payload: { phone: "+14143386255" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "firstName" });
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.contact.create).not.toHaveBeenCalled();
  });

  it("400s with invalid_e164 on a bad phone", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/contacts", headers,
      payload: { firstName: "Ann", phone: "garbage" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "invalid_e164", field: "phone" });
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.contact.create).not.toHaveBeenCalled();
  });

  it("409s with phone_taken on a duplicate phone in the business", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue({ id: "c0", phone: "+14143386255" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/contacts", headers,
      payload: { firstName: "Ann", phone: "+1.414.338.6255" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("phone_taken");
    expect(mockPrisma.contact.create).not.toHaveBeenCalled();
  });
});

describe("GET /api/businesses/:businessId/contacts", () => {
  it("filters by q through a case-insensitive OR on name and phone", async () => {
    mockPrisma.contact.findMany.mockResolvedValue([]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET", url: "/api/businesses/b1/contacts?q=ann", headers,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ contacts: [] });
    expect(mockPrisma.contact.findMany).toHaveBeenCalledWith({
      where: {
        businessId: "b1",
        OR: [
          { name: { contains: "ann", mode: "insensitive" } },
          { phone: { contains: "ann", mode: "insensitive" } },
        ],
      },
      take: 100,
      orderBy: { createdAt: "desc" },
    });
  });

  it("lists the business's last 100 contacts without q", async () => {
    const rows = [{ id: "c1", name: "Ann" }];
    mockPrisma.contact.findMany.mockResolvedValue(rows);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/contacts", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ contacts: rows });
    expect(mockPrisma.contact.findMany).toHaveBeenCalledWith({
      where: { businessId: "b1" },
      take: 100,
      orderBy: { createdAt: "desc" },
    });
  });
});

describe("PUT /api/businesses/:businessId/contacts/:id", () => {
  const existing = { id: "c1", businessId: "b1", name: "Ann", firstName: "Ann", lastName: null, phone: "+14143386255" };

  it("updates a contact with normalized phone for a member", async () => {
    const updated = { id: "c1", businessId: "b1", name: "Anna", firstName: "Anna", lastName: null, phone: "+14143386255" };
    mockPrisma.contact.findFirst.mockResolvedValueOnce(existing).mockResolvedValueOnce(null);
    mockPrisma.contact.update.mockResolvedValue(updated);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/contacts/c1", headers,
      payload: { firstName: " Anna ", phone: "+1 (414) 338-6255" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ contact: updated });
    expect(mockPrisma.contact.update).toHaveBeenCalledWith({
      where: { id: "c1", businessId: "b1" },
      data: { firstName: "Anna", name: "Anna", phone: "+14143386255" },
    });
  });

  it("400s with an empty update", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue(existing);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/contacts/c1", headers, payload: {},
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("empty_update");
    expect(mockPrisma.contact.update).not.toHaveBeenCalled();
  });

  it("404s when the contact does not exist (P2025)", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue(existing);
    mockPrisma.contact.update.mockRejectedValue(
      Object.assign(new Error("Record not found"), { code: "P2025" }),
    );
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/contacts/c1", headers, payload: { firstName: "Anna" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "contact not found" });
  });

  it("404s when the contact does not exist before update", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/contacts/c1", headers, payload: { firstName: "Anna" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "contact not found" });
    expect(mockPrisma.contact.update).not.toHaveBeenCalled();
  });

  it("still surfaces non-P2025 update errors as 500", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue(existing);
    mockPrisma.contact.update.mockRejectedValue(new Error("db down"));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/businesses/b1/contacts/c1", headers, payload: { firstName: "Anna" },
    });
    expect(res.statusCode).toBe(500);
  });
});

describe("DELETE /api/businesses/:businessId/contacts/:id", () => {
  it("409s with contact_in_use when appointments exist", async () => {
    mockPrisma.appointment.count.mockResolvedValue(1);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/contacts/c1", headers });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("contact_in_use");
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({
      where: { businessId: "b1", contactId: "c1" },
    });
    expect(mockPrisma.contact.delete).not.toHaveBeenCalled();
  });

  it("deletes a contact with no appointments", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.contact.delete.mockResolvedValue({ id: "c1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/contacts/c1", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(mockPrisma.contact.delete).toHaveBeenCalledWith({
      where: { id: "c1", businessId: "b1" },
    });
  });

  it("404s when the contact vanished before delete (P2025)", async () => {
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.contact.delete.mockRejectedValue(
      Object.assign(new Error("Record not found"), { code: "P2025" }),
    );
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "DELETE", url: "/api/businesses/b1/contacts/c1", headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "contact not found" });
  });
});
