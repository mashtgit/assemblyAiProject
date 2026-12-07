import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { templateConfig, type BusinessConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    contact: { findFirst: vi.fn() },
    employee: { findFirst: vi.fn() },
    service: { findFirst: vi.fn() },
    vehicle: { findFirst: vi.fn() },
    appointment: { count: vi.fn(), create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const token = signSession({ userId: "u1" }, SECRET, 3600);
const startsAt = "2026-12-10T10:00:00.000Z";
const endsAt = "2026-12-10T11:00:00.000Z";

function membership(config: BusinessConfig = templateConfig("beauty_salon", "Europe/Kyiv")) {
  return {
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "My salon", industry: "beauty_salon", config },
  };
}

function body(overrides: Record<string, unknown> = {}) {
  return { contactId: "c1", employeeId: "e1", status: "booked", startsAt, endsAt, ...overrides };
}

function post(app: FastifyInstance, payload: unknown, auth = true) {
  return app.inject({
    method: "POST", url: "/api/businesses/b1/appointments",
    headers: auth ? { cookie: `session=${token}` } : {},
    payload,
  });
}

function stubMember() {
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
  mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
  mockPrisma.employee.findFirst.mockResolvedValue({ id: "e1" });
  mockPrisma.appointment.count.mockResolvedValue(0);
  mockPrisma.appointment.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: "ap1", ...(data as object) }));
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("POST /api/businesses/:businessId/appointments", () => {
  it("404s for a non-member before touching any related record", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.contact.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("creates a manual appointment for a member", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ note: "first visit" }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ appointment: expect.objectContaining({ id: "ap1" }) });
    expect(mockPrisma.appointment.create).toHaveBeenCalledWith({
      data: {
        businessId: "b1", contactId: "c1", employeeId: "e1",
        serviceId: null, vehicleId: null, status: "booked",
        startsAt: new Date(startsAt), endsAt: new Date(endsAt),
        source: "manual", note: "first visit",
      },
    });
  });

  it("409s on a conflicting slot and creates when free", async () => {
    stubMember();
    mockPrisma.appointment.count.mockResolvedValueOnce(1);
    const app = await buildApp();
    apps.push(app);
    const taken = await post(app, body());
    expect(taken.statusCode).toBe(409);
    expect(taken.json()).toEqual({ error: expect.any(String), code: "slot_taken", field: "startsAt" });
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({
      where: {
        businessId: "b1", employeeId: "e1", status: { in: ["booked"] },
        startsAt: { lt: new Date(endsAt) }, endsAt: { gt: new Date(startsAt) },
      },
    });
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();

    const free = await post(app, body());
    expect(free.statusCode).toBe(200);
    expect(mockPrisma.appointment.create).toHaveBeenCalledOnce();
  });

  it("skips conflict detection when no employee is assigned", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ employeeId: undefined }));
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ businessId: "b1", employeeId: null, source: "manual" }),
    }));
  });

  it("400s on an unknown status key", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ status: "unknown_key" }));
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_status");
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("404s when the contact belongs to another business", async () => {
    stubMember();
    mockPrisma.contact.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "contact_not_found", field: "contactId" });
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });

  it("400s when endsAt is not after startsAt", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await post(app, body({ endsAt: startsAt }));
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_range");
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.create).not.toHaveBeenCalled();
  });
});
