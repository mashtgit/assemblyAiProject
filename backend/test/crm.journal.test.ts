import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { templateConfig } from "../src/crm/templates/index.js";
import { MODULE_KEYS } from "../src/crm/core/services/authorization.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;
const TZ = "Europe/Kyiv";
const NOW = new Date("2026-12-07T12:00:00.000Z");
const THIRTY_DAYS_AGO = new Date("2026-11-06T22:00:00.000Z"); // local midnight in Kyiv
const SEVEN_DAYS_AGO = new Date("2026-11-29T22:00:00.000Z");

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    business: { count: vi.fn(), findUnique: vi.fn() },
    industryModule: { findMany: vi.fn() },
    activity: { findMany: vi.fn() },
    call: { findMany: vi.fn() },
    appointment: { findMany: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

// Module policy: compatible + entitled + activated, so the gated journal route stays reachable.
const MODULES = MODULE_KEYS.map((key) => key);
function policyFacts(disabled: string[] = []) {
  return {
    industry: "beauty_salon",
    planId: "default",
    businessModules: MODULES.map((moduleKey) => ({ moduleKey, enabled: !disabled.includes(moduleKey) })),
    plan: { modules: MODULES.map((moduleKey) => ({ moduleKey })) },
  };
}
function stubPolicy(disabled: string[] = []) {
  mockPrisma.business.findUnique.mockResolvedValue(policyFacts(disabled));
  mockPrisma.industryModule.findMany.mockResolvedValue(MODULES.map((moduleKey) => ({ moduleKey })));
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
let headers: { cookie: string };

const membership = {
  businessId: "b1", userId: "u1", role: "owner",
  business: {
    id: "b1", name: "My salon", industry: "beauty_salon",
    config: templateConfig("beauty_salon", TZ),
  },
};

// Persisted events (Task 8): display data lives in the metadata snapshot.
const activityRows = [
  {
    id: "act-appt-1", businessId: "b1", eventType: "appointment", actorType: "ambiguous", actorId: null,
    entityType: "appointment", entityId: "ap-1",
    metadata: { status: "done", contactName: "Dana", employeeName: "Mary", serviceName: "Haircut" },
    occurredAt: new Date("2026-12-06T20:00:00.000Z"),
  },
  {
    id: "act-call-1", businessId: "b1", eventType: "call", actorType: "agent", actorId: "a1",
    entityType: "call", entityId: "call-1",
    metadata: { direction: "inbound", status: "completed", durationSeconds: 120, callerName: "Ann", from: "+1555001", agentName: "Reception" },
    occurredAt: new Date("2026-12-06T09:00:00.000Z"),
  },
  {
    id: "act-call-2", businessId: "b1", eventType: "call", actorType: "agent", actorId: "a2",
    entityType: "call", entityId: "call-2",
    metadata: { direction: "inbound", status: "completed", durationSeconds: 120, callerName: "Bob", from: "+1555002", agentName: "Main" },
    occurredAt: new Date("2026-12-05T09:00:00.000Z"),
  },
];

function stubData(businessCount = 1) {
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
  mockPrisma.business.count.mockResolvedValue(businessCount);
  mockPrisma.activity.findMany.mockResolvedValue(activityRows);
  stubPolicy();
}

function list(app: FastifyInstance, query = "", auth = true) {
  return app.inject({
    method: "GET", url: `/api/businesses/b1/journal${query ? `?${query}` : ""}`,
    headers: auth ? headers : {},
  });
}

type ActivityQuery = {
  where: {
    businessId: string;
    occurredAt: { gte: Date; lte: Date };
    entityType: { in: string[] };
  };
  orderBy: { occurredAt: string };
  take: number;
};
function activityQuery(): ActivityQuery {
  return mockPrisma.activity.findMany.mock.calls[0]?.[0] as ActivityQuery;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  headers = { cookie: `session=${signSession({ userId: "u1" }, SECRET, 3600)}` };
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
});

afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
  vi.useRealTimers();
});

describe("GET /api/businesses/:businessId/journal", () => {
  it("404s when the journal module is disabled", async () => {
    stubData();
    stubPolicy(["journal"]);
    const app = await buildApp();
    apps.push(app);
    const res = await list(app);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "journal module disabled" });
    expect(mockPrisma.business.count).not.toHaveBeenCalled();
    expect(mockPrisma.activity.findMany).not.toHaveBeenCalled();
  });

  it("requires a session and 404s for a non-member before any data access", async () => {
    stubData();
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);

    expect((await list(app, "", false)).statusCode).toBe(401);
    expect(mockPrisma.businessMember.findFirst).not.toHaveBeenCalled();

    const res = await list(app);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "business not found" });
    expect(mockPrisma.businessMember.findFirst).toHaveBeenCalledOnce();
    expect(mockPrisma.business.count).not.toHaveBeenCalled();
    expect(mockPrisma.activity.findMany).not.toHaveBeenCalled();
  });

  it("reads the persisted Activity log scoped to the business, in the window", async () => {
    stubData(2);
    const app = await buildApp();
    apps.push(app);
    const res = await list(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().businessCount).toBe(2);
    expect(mockPrisma.activity.findMany).toHaveBeenCalledTimes(1);
    expect(activityQuery()).toEqual({
      where: {
        businessId: "b1",
        occurredAt: { gte: THIRTY_DAYS_AGO, lte: NOW },
        entityType: { in: ["call", "appointment"] },
      },
      orderBy: { occurredAt: "desc" },
      take: 200,
    });
    // source tables are no longer read: the journal survives their deletion
    expect(mockPrisma.call.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.findMany).not.toHaveBeenCalled();
  });

  it("maps Activity rows to the legacy JournalEvent shape, sorted by occurredAt desc", async () => {
    stubData(1);
    const app = await buildApp();
    apps.push(app);
    const res = await list(app);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      businessCount: 1,
      events: [
        {
          id: "act-appt-1", type: "appointment", at: "2026-12-06T20:00:00.000Z",
          title: "Dana", subtitle: "Haircut",
          meta: { status: "done", employee: "Mary", service: "Haircut" },
        },
        {
          id: "act-call-1", type: "call", at: "2026-12-06T09:00:00.000Z",
          title: "Ann", subtitle: "Reception",
          meta: { direction: "inbound", status: "completed", durationSeconds: 120 },
        },
        {
          id: "act-call-2", type: "call", at: "2026-12-05T09:00:00.000Z",
          title: "Bob", subtitle: "Main",
          meta: { direction: "inbound", status: "completed", durationSeconds: 120 },
        },
      ],
    });
  });

  it("falls back to from/employee when snapshot names are missing", async () => {
    stubData(1);
    mockPrisma.activity.findMany.mockResolvedValue([
      {
        id: "act-1", entityType: "call", occurredAt: new Date("2026-12-06T09:00:00.000Z"),
        metadata: { from: "+1555001", direction: null, status: "completed", durationSeconds: null, agentName: null },
      },
      {
        id: "act-2", entityType: "appointment", occurredAt: new Date("2026-12-06T08:00:00.000Z"),
        metadata: { status: "booked", employeeName: "Mary" },
      },
    ]);
    const app = await buildApp();
    apps.push(app);
    const res = await list(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().events).toEqual([
      {
        id: "act-1", type: "call", at: "2026-12-06T09:00:00.000Z",
        title: "+1555001", subtitle: null,
        meta: { direction: null, status: "completed", durationSeconds: null },
      },
      {
        id: "act-2", type: "appointment", at: "2026-12-06T08:00:00.000Z",
        title: "Appointment", subtitle: "Mary",
        meta: { status: "booked", employee: "Mary", service: null },
      },
    ]);
  });

  it("defaults to a 30-day window and honors days in the business timezone", async () => {
    stubData(2);
    const app = await buildApp();
    apps.push(app);
    await list(app);
    expect(activityQuery().where.occurredAt).toEqual({ gte: THIRTY_DAYS_AGO, lte: NOW });

    mockPrisma.activity.findMany.mockClear();
    const res = await list(app, "days=7");
    expect(res.statusCode).toBe(200);
    expect(activityQuery().where.occurredAt).toEqual({ gte: SEVEN_DAYS_AGO, lte: NOW });
  });
});
