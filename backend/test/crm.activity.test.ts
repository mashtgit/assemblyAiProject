import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { recordActivity } from "../src/crm/core/services/activity.js";
import { templateConfig } from "../src/crm/templates/index.js";
import { MODULE_KEYS } from "../src/crm/core/services/authorization.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

// Module policy: compatible + entitled + activated, so gated routes stay reachable.
const MODULES = MODULE_KEYS.map((key) => key);
function stubPolicy() {
  mockPrisma.business.findUnique.mockResolvedValue({
    industry: "beauty_salon",
    planId: "default",
    businessModules: MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
    plan: { modules: MODULES.map((moduleKey) => ({ moduleKey })) },
  });
  mockPrisma.industryModule.findMany.mockResolvedValue(MODULES.map((moduleKey) => ({ moduleKey })));
  mockPrisma.appointmentStatus.findMany.mockResolvedValue([
    { key: "booked", kind: "active", isFinal: false },
    { key: "done", kind: "completed", isFinal: true },
    { key: "cancelled", kind: "cancelled", isFinal: true },
  ]);
  mockPrisma.appointmentStatus.findFirst.mockResolvedValue({ isFinal: false });
}

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    business: { count: vi.fn(), findUnique: vi.fn() },
    industryModule: { findMany: vi.fn() },
    contact: { findFirst: vi.fn(), create: vi.fn() },
    employee: { findFirst: vi.fn() },
    employeeService: { findUnique: vi.fn() },
    service: { findFirst: vi.fn() },
    vehicle: { findFirst: vi.fn() },
    appointment: { findFirst: vi.fn(), create: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    appointmentStatus: { findMany: vi.fn(), findFirst: vi.fn() },
    call: { findMany: vi.fn() },
    activity: { create: vi.fn(), findMany: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
// createAppointment serializes slot check+insert in a transaction (advisory lock).
Object.assign(mockPrisma, {
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
  $executeRaw: vi.fn(async () => 1),
  $executeRawUnsafe: vi.fn(async () => 1),
});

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
  business: {
    id: "b1", name: "My salon", industry: "beauty_salon",
    config: templateConfig("beauty_salon", "UTC"),
  },
};

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction/$executeRaw are fns on the root mock
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
  mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1", name: "Dana" });
  mockPrisma.employee.findFirst.mockResolvedValue({ id: "e1", name: "Mary" });
  mockPrisma.employeeService.findUnique.mockResolvedValue({ id: "es1" });
  mockPrisma.service.findFirst.mockResolvedValue({ id: "s1", name: "Haircut" });
  mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1" });
  mockPrisma.appointment.count.mockResolvedValue(0);
  mockPrisma.activity.create.mockResolvedValue({ id: "act1" });
  stubPolicy();
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("recordActivity", () => {
  it("persists business scope, actor and entity", async () => {
    await recordActivity({
      businessId: "b1", eventType: "contact.created", actorType: "user", actorId: "u1",
      entityType: "contact", entityId: "c1", metadata: { name: "Dana" },
    });
    expect(mockPrisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "b1", eventType: "contact.created", actorType: "user", actorId: "u1",
        entityType: "contact", entityId: "c1", metadata: { name: "Dana" },
      }),
    });
  });

  it("strips transcript/secret material from metadata", async () => {
    await recordActivity({
      businessId: "b1", eventType: "call.completed", actorType: "agent", actorId: "a1",
      entityType: "call", entityId: "call1",
      metadata: { status: "done", transcriptText: "words words", token: "abc", sessionSecret: "x" },
    });
    const data = mockPrisma.activity.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.metadata).toEqual({ status: "done" });
  });

  it("never throws into the caller when the write fails", async () => {
    mockPrisma.activity.create.mockRejectedValue(new Error("db down"));
    await expect(recordActivity({
      businessId: "b1", eventType: "contact.created", actorType: "user", actorId: "u1",
      entityType: "contact", entityId: "c1",
    })).resolves.toBeUndefined();
  });

  it("confines a failed journal write to a savepoint when inside a caller transaction", async () => {
    const tx = {
      activity: { create: vi.fn().mockRejectedValue(new Error("journal insert failed")) },
      $executeRawUnsafe: vi.fn(async () => 1),
    };
    await expect(recordActivity({
      businessId: "b1", eventType: "appointment.created", actorType: "user", actorId: "u1",
      entityType: "appointment", entityId: "ap1",
    }, tx as never)).resolves.toBeUndefined();
    const sqls = tx.$executeRawUnsafe.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(sqls).toEqual(["SAVEPOINT record_activity", "ROLLBACK TO SAVEPOINT record_activity"]);
  });
});

describe("emission from Core mutations", () => {
  it("emits an Activity row when a contact is created", async () => {
    mockPrisma.contact.findFirst.mockResolvedValue(null); // phone is free
    mockPrisma.contact.create.mockResolvedValue({ id: "c1", name: "Dana" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/contacts", headers,
      payload: { firstName: "Dana", phone: "+15551234567" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "b1", eventType: "contact.created", actorType: "user", actorId: "u1",
        entityType: "contact", entityId: "c1", metadata: { name: "Dana" },
      }),
    });
  });

  it("emits an Activity row with a name snapshot when an appointment is created", async () => {
    mockPrisma.appointment.create.mockResolvedValue({
      id: "ap1", contactId: "c1", employeeId: "e1", serviceId: "s1", status: "booked",
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/businesses/b1/appointments", headers,
      payload: {
        contactId: "c1", employeeId: "e1", serviceId: "s1", status: "booked",
        startsAt: "2026-12-12T10:00:00.000Z", endsAt: "2026-12-12T11:00:00.000Z",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "b1", eventType: "appointment.created", actorType: "user", actorId: "u1",
        entityType: "appointment", entityId: "ap1",
        metadata: expect.objectContaining({
          status: "booked", contactName: "Dana", employeeName: "Mary", serviceName: "Haircut",
        }),
      }),
    });
  });
});

describe("journal reads Activity (survives source deletion)", () => {
  it("renders events from Activity rows without touching source tables", async () => {
    mockPrisma.business.count.mockResolvedValue(1);
    mockPrisma.activity.findMany.mockResolvedValue([
      {
        id: "act1", businessId: "b1", eventType: "appointment", actorType: "ambiguous", actorId: null,
        entityType: "appointment", entityId: "ap-deleted",
        metadata: { status: "done", contactName: "Dana", employeeName: "Mary", serviceName: "Haircut" },
        occurredAt: new Date("2026-12-06T20:00:00.000Z"),
      },
    ]);
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/api/businesses/b1/journal", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().events).toEqual([
      {
        id: "act1", type: "appointment", at: "2026-12-06T20:00:00.000Z",
        title: "Dana", subtitle: "Haircut",
        meta: { status: "done", employee: "Mary", service: "Haircut" },
      },
    ]);
    expect(mockPrisma.appointment.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.call.findMany).not.toHaveBeenCalled();
  });
});
