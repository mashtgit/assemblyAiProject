import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { templateConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;
const TZ = "Europe/Kyiv";
const NOW = new Date("2026-12-07T12:00:00.000Z");
const THIRTY_DAYS_AGO = new Date("2026-11-06T22:00:00.000Z"); // local midnight in Kyiv
const SEVEN_DAYS_AGO = new Date("2026-11-29T22:00:00.000Z");

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    business: { count: vi.fn() },
    call: { findMany: vi.fn() },
    appointment: { findMany: vi.fn() },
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
let headers: { cookie: string };

const membership = {
  businessId: "b1", userId: "u1", role: "owner",
  business: {
    id: "b1", name: "My salon", industry: "beauty_salon",
    config: templateConfig("beauty_salon", TZ),
  },
};

const callLinked = {
  id: "call-1", userId: "u1", agentId: "a1", direction: "inbound", status: "completed",
  from: "+1555001", to: "+1555999", callerName: "Ann", durationSeconds: 120,
  createdAt: new Date("2026-12-06T09:00:00.000Z"), agent: { name: "Reception" },
};
const callUnassigned = {
  ...callLinked, id: "call-2", agentId: "a2", from: "+1555002", callerName: "Bob",
  createdAt: new Date("2026-12-05T09:00:00.000Z"), agent: { name: "Main" },
};
const appointment = {
  id: "ap-1", businessId: "b1", status: "done",
  startsAt: new Date("2026-12-06T20:00:00.000Z"),
  contact: { name: "Dana" }, employee: { name: "Mary" }, service: { name: "Haircut" },
};

function stubData(businessCount = 1) {
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership);
  mockPrisma.business.count.mockResolvedValue(businessCount);
  mockPrisma.call.findMany.mockImplementation(async ({ where }: { where: { agent: { is: { businessId: string | null } } } }) =>
    where.agent.is.businessId === "b1" ? [callLinked] : [callUnassigned]);
  mockPrisma.appointment.findMany.mockResolvedValue([appointment]);
}

function list(app: FastifyInstance, query = "", auth = true) {
  return app.inject({
    method: "GET", url: `/api/businesses/b1/journal${query ? `?${query}` : ""}`,
    headers: auth ? headers : {},
  });
}

type CallQuery = {
  where: { userId: string; createdAt: { gte: Date }; agent: { is: { businessId: string | null } } };
  include: { agent: { select: { name: boolean } } };
  orderBy: { createdAt: string };
  take: number;
};
function callQuery(index: number): CallQuery {
  return mockPrisma.call.findMany.mock.calls[index]?.[0] as CallQuery;
}
type AppointmentQuery = {
  where: { businessId: string; startsAt: { gte: Date; lte: Date } };
  include: { contact: boolean; employee: boolean; service: boolean };
  orderBy: { startsAt: string };
};
function appointmentQuery(): AppointmentQuery {
  return mockPrisma.appointment.findMany.mock.calls[0]?.[0] as AppointmentQuery;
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
    expect(mockPrisma.call.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.findMany).not.toHaveBeenCalled();
  });

  it("adds the second call.findMany for unassigned agents only when the user has one business", async () => {
    stubData(1);
    const app = await buildApp();
    apps.push(app);
    const res = await list(app);
    expect(res.statusCode).toBe(200);

    expect(mockPrisma.business.count).toHaveBeenCalledWith({
      where: { members: { some: { userId: "u1" } } },
    });
    expect(mockPrisma.call.findMany).toHaveBeenCalledTimes(2);
    expect(callQuery(0)).toEqual({
      where: { userId: "u1", createdAt: { gte: THIRTY_DAYS_AGO }, agent: { is: { businessId: "b1" } } },
      include: { agent: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    expect(callQuery(1)).toEqual({
      where: { userId: "u1", createdAt: { gte: THIRTY_DAYS_AGO }, agent: { is: { businessId: null } } },
      include: { agent: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    expect(res.json().events).toContainEqual(expect.objectContaining({ id: "call-2", type: "call" }));
  });

  it("does not query unassigned calls when the user has two businesses", async () => {
    stubData(2);
    const app = await buildApp();
    apps.push(app);
    const res = await list(app);
    expect(res.statusCode).toBe(200);
    expect(res.json().businessCount).toBe(2);
    expect(mockPrisma.call.findMany).toHaveBeenCalledTimes(1);
    expect(callQuery(0).where.agent.is.businessId).toBe("b1");
    expect(res.json().events).not.toContainEqual(expect.objectContaining({ id: "call-2" }));
  });

  it("never queries calls without an agent join", async () => {
    stubData(1);
    const app = await buildApp();
    apps.push(app);
    await list(app);
    expect(mockPrisma.call.findMany).toHaveBeenCalled();
    for (const call of mockPrisma.call.findMany.mock.calls) {
      const query = call[0] as CallQuery;
      expect(Object.keys(query.where.agent?.is ?? {})).toEqual(["businessId"]);
      expect(query.where).not.toHaveProperty("agentId");
    }
  });

  it("merges calls and appointments sorted by at desc, with titles and metadata", async () => {
    stubData(1);
    const app = await buildApp();
    apps.push(app);
    const res = await list(app);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      businessCount: 1,
      events: [
        {
          id: "ap-1", type: "appointment", at: "2026-12-06T20:00:00.000Z",
          title: "Dana", subtitle: "Haircut",
          meta: { status: "done", employee: "Mary", service: "Haircut" },
        },
        {
          id: "call-1", type: "call", at: "2026-12-06T09:00:00.000Z",
          title: "Ann", subtitle: "Reception",
          meta: { direction: "inbound", status: "completed", durationSeconds: 120 },
        },
        {
          id: "call-2", type: "call", at: "2026-12-05T09:00:00.000Z",
          title: "Bob", subtitle: "Main",
          meta: { direction: "inbound", status: "completed", durationSeconds: 120 },
        },
      ],
    });
    expect(appointmentQuery()).toEqual({
      where: { businessId: "b1", startsAt: { gte: THIRTY_DAYS_AGO, lte: NOW } },
      include: { contact: true, employee: true, service: true },
      orderBy: { startsAt: "desc" },
    });
  });

  it("defaults to a 30-day window and honors days in the business timezone", async () => {
    stubData(2);
    const app = await buildApp();
    apps.push(app);
    await list(app);
    expect(callQuery(0).where.createdAt.gte).toEqual(THIRTY_DAYS_AGO);
    expect(appointmentQuery().where.startsAt).toEqual({ gte: THIRTY_DAYS_AGO, lte: NOW });

    mockPrisma.call.findMany.mockClear();
    mockPrisma.appointment.findMany.mockClear();
    const res = await list(app, "days=7");
    expect(res.statusCode).toBe(200);
    expect(callQuery(0).where.createdAt.gte).toEqual(SEVEN_DAYS_AGO);
    expect(appointmentQuery().where.startsAt).toEqual({ gte: SEVEN_DAYS_AGO, lte: NOW });
  });
});
