import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { crmRoutes } from "../src/crm/index.js";
import { allModuleKeys } from "../src/crm/templates/index.js";
import { cancelAppointment, type Actor, updateAppointment } from "../src/crm/core/services/appointments.js";
import { templateConfig, type BusinessConfig } from "../src/crm/templates/index.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    businessMember: { findFirst: vi.fn() },
    contact: { findFirst: vi.fn() },
    employee: { findFirst: vi.fn() },
    service: { findFirst: vi.fn() },
    vehicle: { findFirst: vi.fn(), findUnique: vi.fn() },
    business: { findUnique: vi.fn() },
    industryModule: { findMany: vi.fn() },
    appointmentStatus: { findMany: vi.fn(), findFirst: vi.fn() },
    employeeService: { findUnique: vi.fn() },
    appointment: {
      count: vi.fn(), create: vi.fn(), findMany: vi.fn(),
      findUnique: vi.fn(), update: vi.fn(), delete: vi.fn(),
    },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
// create/updateAppointment serialize slot check+write in a transaction (advisory lock).
Object.assign(mockPrisma, {
  $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockPrisma)),
  $executeRaw: vi.fn(async () => 1),
  $executeRawUnsafe: vi.fn(async () => 1),
});

// Module policy: compatible + entitled + activated, so gated routes stay reachable.
const MODULES = allModuleKeys();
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
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(crmRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const headers = { cookie: `session=${signSession({ userId: "u1" }, SECRET, 3600)}` };
const startsAt = "2026-12-10T10:00:00.000Z";
const endsAt = "2026-12-10T11:00:00.000Z";
const movedStartsAt = "2026-12-10T12:00:00.000Z";
const movedEndsAt = "2026-12-10T13:00:00.000Z";

function membership(config: BusinessConfig = templateConfig("beauty_salon", "Europe/Kyiv")) {
  return {
    businessId: "b1", userId: "u1", role: "owner",
    business: { id: "b1", name: "My salon", industry: "beauty_salon", config },
  };
}

function existing(overrides: Record<string, unknown> = {}) {
  return {
    id: "ap1", businessId: "b1", contactId: "c1", employeeId: "e1",
    serviceId: null, vehicleId: null, status: "booked",
    startsAt: new Date(startsAt), endsAt: new Date(endsAt), note: null,
    ...overrides,
  };
}

function stubMember() {
  mockPrisma.businessMember.findFirst.mockResolvedValue(membership());
  mockPrisma.appointment.findUnique.mockResolvedValue(existing());
  mockPrisma.appointment.count.mockResolvedValue(0);
  mockPrisma.employeeService.findUnique.mockResolvedValue({ id: "es1" });
  mockPrisma.appointment.update.mockImplementation(async ({ data }: { data: unknown }) => ({ id: "ap1", ...(data as object) }));
  mockPrisma.appointment.delete.mockResolvedValue({ id: "ap1" });
  mockPrisma.appointment.findMany.mockResolvedValue([existing()]);
}

function list(app: FastifyInstance, query = "", auth = true) {
  return app.inject({
    method: "GET", url: `/api/businesses/b1/appointments${query ? `?${query}` : ""}`,
    headers: auth ? headers : {},
  });
}

function update(app: FastifyInstance, id = "ap1", payload: Record<string, unknown> = {}, auth = true) {
  return app.inject({
    method: "PUT", url: `/api/businesses/b1/appointments/${id}`,
    headers: auth ? headers : {}, payload,
  });
}

function remove(app: FastifyInstance, id = "ap1", auth = true) {
  return app.inject({
    method: "DELETE", url: `/api/businesses/b1/appointments/${id}`,
    headers: auth ? headers : {},
  });
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction/$executeRaw are fns on the root mock
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  stubPolicy();
});
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("appointments CRUD — membership and auth", () => {
  it("404s for a non-member on all three routes before touching appointment data", async () => {
    mockPrisma.businessMember.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    for (const res of [
      await list(app),
      await update(app, "ap1", { status: "done" }),
      await remove(app),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "business not found" });
    }
    expect(mockPrisma.appointment.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.delete).not.toHaveBeenCalled();
  });

  it("401s without a session", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await list(app, "", false);
    expect(res.statusCode).toBe(401);
    expect(mockPrisma.businessMember.findFirst).not.toHaveBeenCalled();
  });
});

describe("GET /api/businesses/:businessId/appointments", () => {
  it("returns appointments ordered by startsAt and limited to 500", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await list(app);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ appointments: [expect.objectContaining({ id: "ap1" })] });
    expect(mockPrisma.appointment.findMany).toHaveBeenCalledWith({
      where: { businessId: "b1" },
      orderBy: { startsAt: "asc" },
      take: 500,
    });
  });

  it("maps from/to into a startsAt range and applies optional filters", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const from = "2026-12-10T00:00:00.000Z";
    const to = "2026-12-10T23:59:59.000Z";
    const res = await list(app, `from=${from}&to=${to}&employeeId=e1&contactId=c1&status=booked`);
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.findMany).toHaveBeenCalledWith({
      where: {
        businessId: "b1",
        startsAt: { gte: new Date(from), lte: new Date(to) },
        employeeId: "e1",
        contactId: "c1",
        status: "booked",
      },
      orderBy: { startsAt: "asc" },
      take: 500,
    });
  });
});

describe("PUT /api/businesses/:businessId/appointments/:id", () => {
  it("409s with slot_taken when the moved slot is occupied by another appointment", async () => {
    stubMember();
    mockPrisma.appointment.count.mockResolvedValueOnce(1);
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { startsAt: movedStartsAt, endsAt: movedEndsAt });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: expect.any(String), code: "slot_taken", field: "startsAt" });
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith({
      where: {
        businessId: "b1", employeeId: "e1", status: { in: [] },
        startsAt: { lt: new Date(movedEndsAt) }, endsAt: { gt: new Date(movedStartsAt) },
        id: { not: "ap1" },
      },
    });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("400s a reschedule outside working hours", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", {
      startsAt: "2026-12-10T05:00:00.000Z", endsAt: "2026-12-10T06:00:00.000Z",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "outside_working_hours" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("400s a reschedule onto a closed date", async () => {
    const config = templateConfig("beauty_salon", "Europe/Kyiv");
    config.schedule.closedDates = [{ date: "2026-01-02" }];
    stubMember();
    mockPrisma.businessMember.findFirst.mockResolvedValue(membership(config));
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", {
      startsAt: "2026-01-02T10:00:00.000Z", endsAt: "2026-01-02T11:00:00.000Z",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "closed_date" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("keeps the current duration when only startsAt is moved", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { startsAt: movedStartsAt });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: { startsAt: new Date(movedStartsAt), endsAt: new Date(movedEndsAt) },
    });
  });

  it("400s with employee_not_eligible when the new employee does not provide the service", async () => {
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({ serviceId: "s1" }));
    mockPrisma.employee.findFirst.mockResolvedValue({ id: "e2" });
    mockPrisma.employeeService.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { employeeId: "e2" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "employee does not provide this service",
      code: "employee_not_eligible",
      field: "employeeId",
    });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("still allows a status-only update on an appointment outside hours", async () => {
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({
      startsAt: new Date("2026-12-10T05:00:00.000Z"),
      endsAt: new Date("2026-12-10T06:00:00.000Z"),
    }));
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "done" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
  });

  it("updates a free slot and excludes the appointment itself from the conflict count", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { startsAt: movedStartsAt, endsAt: movedEndsAt });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ appointment: expect.objectContaining({ id: "ap1" }) });
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { not: "ap1" } }),
    }));
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: { startsAt: new Date(movedStartsAt), endsAt: new Date(movedEndsAt) },
    });
  });

  it("400s on a status that is not a key in the business config", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "bogus" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: expect.any(String), code: "invalid_status", field: "status" });
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("404s when a referenced employee belongs to another business", async () => {
    stubMember();
    mockPrisma.employee.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { employeeId: "foreign" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "employee_not_found", field: "employeeId" });
    expect(mockPrisma.employee.findFirst).toHaveBeenCalledWith({ where: { id: "foreign", businessId: "b1" } });
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("400s on a non-string employeeId instead of silently clearing the link", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { employeeId: 42 });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "employeeId" });
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("400s on an object serviceId instead of silently clearing", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { serviceId: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "serviceId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("clears the link for an explicit null employeeId", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { employeeId: null });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: { employeeId: null },
    });
  });

  it("treats an empty employeeId as unassigned without a false slot conflict", async () => {
    stubMember();
    mockPrisma.appointment.count.mockResolvedValue(1);
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { employeeId: "" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.count).not.toHaveBeenCalled();
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: { employeeId: null },
    });
  });

  it("404s when the appointment is missing or belongs to another business", async () => {
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "foreign", { status: "done" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "appointment not found" });
    expect(mockPrisma.appointment.findUnique).toHaveBeenCalledWith({ where: { id: "foreign", businessId: "b1" } });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("404s only on a P2025 update error and rethrows other errors", async () => {
    stubMember();
    mockPrisma.appointment.update.mockRejectedValueOnce(Object.assign(new Error("Record not found"), { code: "P2025" }));
    mockPrisma.appointment.update.mockRejectedValueOnce(new Error("database unavailable"));
    const app = await buildApp();
    apps.push(app);
    const missing = await update(app, "ap1", { status: "done" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "appointment not found" });
    const broken = await update(app, "ap1", { status: "done" });
    expect(broken.statusCode).toBe(500);
  });

  it("400s when transitioning from a final status", async () => {
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({ status: "done" }));
    mockPrisma.appointmentStatus.findFirst.mockResolvedValue({ isFinal: true });
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "booked" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "status_transition_not_allowed" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("400s when transitioning from final status via config fallback (empty table)", async () => {
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({ status: "done" }));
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
        ],
      },
    });
    mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v1", contactId: "c1" });
    const result = await updateAppointment({
      businessId: "b1",
      actor: { kind: "user", id: "u1" },
      id: "ap1",
      body: { status: "booked" },
    });
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("status_transition_not_allowed");
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("rejects marking a future appointment done before it starts", async () => {
    const futureStart = new Date(Date.now() + 2 * 86_400_000);
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({
      startsAt: futureStart, endsAt: new Date(futureStart.getTime() + 3_600_000),
    }));
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "done" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "cannot complete before the appointment starts",
      code: "status_not_started",
      field: "status",
    });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("stamps completedAt when marking a started appointment done", async () => {
    const pastStart = new Date(Date.now() - 2 * 86_400_000);
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({
      startsAt: pastStart, endsAt: new Date(pastStart.getTime() + 3_600_000),
    }));
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "done" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: expect.objectContaining({ status: "done", completedAt: expect.any(Date) }),
    });
  });

  it("stamps cancelledAt when cancelling an appointment", async () => {
    const futureStart = new Date(Date.now() + 2 * 86_400_000);
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({
      startsAt: futureStart, endsAt: new Date(futureStart.getTime() + 3_600_000),
    }));
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "cancelled" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: expect.objectContaining({ status: "cancelled", cancelledAt: expect.any(Date) }),
    });
  });

  it("reopens a cancellation before the slot when the slot is still free", async () => {
    const futureStart = new Date(Date.now() + 2 * 86_400_000);
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({
      status: "cancelled", startsAt: futureStart, endsAt: new Date(futureStart.getTime() + 3_600_000),
    }));
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "booked" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: expect.objectContaining({ status: "booked", cancelledAt: null }),
    });
    // Reopening re-takes the slot, so conflicts are checked again (excluding this row).
    expect(mockPrisma.appointment.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { not: "ap1" } }) }),
    );
  });

  it("rejects reopening a cancellation after the slot time", async () => {
    const pastStart = new Date(Date.now() - 2 * 86_400_000);
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({
      status: "cancelled", startsAt: pastStart, endsAt: new Date(pastStart.getTime() + 3_600_000),
    }));
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "booked" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "status_transition_not_allowed", field: "status" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("rejects moving a completed appointment to cancelled", async () => {
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({ status: "done" }));
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "cancelled" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "status_transition_not_allowed" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("409s when reopening a cancellation whose slot was taken meanwhile", async () => {
    const futureStart = new Date(Date.now() + 2 * 86_400_000);
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({
      status: "cancelled", startsAt: futureStart, endsAt: new Date(futureStart.getTime() + 3_600_000),
    }));
    mockPrisma.appointment.count.mockResolvedValue(1);
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "booked" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "slot_taken", field: "startsAt" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });
});

describe("cancelAppointment (service)", () => {
  const actor: Actor = { kind: "user", id: "u1" };

  it("400s when no cancelled status exists in the business AppointmentStatus table", async () => {
    mockPrisma.appointmentStatus.findMany.mockResolvedValue([
      { key: "booked", kind: "active", isFinal: false },
      { key: "done", kind: "completed", isFinal: true },
    ]);
    mockPrisma.appointmentStatus.findFirst.mockResolvedValue(null);
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({ status: "booked" }));
    const result = await cancelAppointment({ businessId: "b1", actor, id: "ap1" });
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("no_cancelled_status");
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("uses the cancelled status key from the AppointmentStatus table", async () => {
    mockPrisma.appointmentStatus.findMany.mockResolvedValue([
      { key: "booked", kind: "active", isFinal: false },
      { key: "cancelled", kind: "cancelled", isFinal: true },
    ]);
    mockPrisma.appointmentStatus.findFirst.mockResolvedValue({ key: "cancelled" });
    mockPrisma.appointment.findUnique.mockResolvedValue(existing({ status: "booked" }));
    mockPrisma.appointment.update.mockResolvedValue({ id: "ap1", status: "cancelled" });
    const result = await cancelAppointment({ businessId: "b1", actor, id: "ap1" });
    expect(result.ok).toBe(true);
    expect(mockPrisma.appointment.update).toHaveBeenCalledWith({
      where: { id: "ap1", businessId: "b1" },
      data: expect.objectContaining({ status: "cancelled", cancelledAt: expect.any(Date) }),
    });
  });
});

describe("DELETE /api/businesses/:businessId/appointments/:id", () => {
  it("404s for a foreign or missing appointment without deleting", async () => {
    stubMember();
    mockPrisma.appointment.findUnique.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await remove(app, "foreign");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "appointment not found" });
    expect(mockPrisma.appointment.findUnique).toHaveBeenCalledWith({ where: { id: "foreign", businessId: "b1" } });
    expect(mockPrisma.appointment.delete).not.toHaveBeenCalled();
  });

  it("deletes an owned appointment and returns { ok: true }", async () => {
    stubMember();
    const app = await buildApp();
    apps.push(app);
    const res = await remove(app);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(mockPrisma.appointment.delete).toHaveBeenCalledWith({ where: { id: "ap1", businessId: "b1" } });
  });

  it("404s only on a P2025 delete error and rethrows other errors", async () => {
    stubMember();
    mockPrisma.appointment.delete.mockRejectedValueOnce(Object.assign(new Error("Record not found"), { code: "P2025" }));
    mockPrisma.appointment.delete.mockRejectedValueOnce(new Error("database unavailable"));
    const app = await buildApp();
    apps.push(app);
    const missing = await remove(app);
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "appointment not found" });
    const broken = await remove(app);
    expect(broken.statusCode).toBe(500);
  });
});

describe("PUT /api/businesses/:businessId/appointments/:id — auto service rules", () => {
  function autoMembership() {
    return {
      businessId: "b1", userId: "u1", role: "owner",
      business: {
        id: "b1", name: "Garage", industry: "auto_service",
        config: { ...templateConfig("auto_service", "Europe/Kyiv"), makes: ["Toyota"] },
      },
    };
  }
  function autoExisting() {
    return existing({ serviceId: "s1", vehicleId: "v1" });
  }
  function stubAutoMember(make = "Lada", fuel = "Gasoline") {
    mockPrisma.businessMember.findFirst.mockResolvedValue(autoMembership());
    mockPrisma.appointment.findUnique.mockResolvedValue(autoExisting());
    mockPrisma.appointment.count.mockResolvedValue(0);
    mockPrisma.employeeService.findUnique.mockResolvedValue({ id: "es1" });
    mockPrisma.appointment.update.mockImplementation(async ({ data }: { data: unknown }) => ({ id: "ap1", ...(data as object) }));
    mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1", contactId: "c1" });
    mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v1", contactId: "c1", make, fuel });
  }

  it("still allows a status-only update when the stored make is not serviced", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { status: "done" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalled();
    // The make check is gated on relation-touching keys, so status-only never queries the make.
    expect(mockPrisma.vehicle.findUnique).not.toHaveBeenCalledWith({ where: { id: "v1" }, select: { make: true } });
  });

  it("still allows a note-only update when the stored make is not serviced", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { note: "x" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalled();
  });

  it("still allows a time-only update when the stored make is not serviced", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { startsAt: movedStartsAt });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalled();
  });

  it("rejects a vehicle-touching update when the stored make is not serviced", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { vehicleId: "v1" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "vehicle_make_not_serviceable", field: "vehicleId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("rejects a service-touching update when the stored make is not serviced", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { serviceId: "s1" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "vehicle_make_not_serviceable", field: "vehicleId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("rejects a contact-touching update when the stored make is not serviced", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { contactId: "c1" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "vehicle_make_not_serviceable", field: "vehicleId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("rejects a vehicle-touching update when the stored fuel is not serviced", async () => {
    stubAutoMember("Toyota", "LPG");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { vehicleId: "v1" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "vehicle_fuel_not_serviceable", field: "vehicleId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("requires a service when clearing the service on an auto appointment", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { serviceId: null });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "service_required", field: "serviceId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("keeps the stored vehicle for effective checks when vehicleId is null", async () => {
    stubAutoMember("Toyota");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { vehicleId: null });
    // null ?? current keeps the stored vehicle, so this is neither vehicle_required
    // nor vehicle_make_not_serviceable (stored make is serviced) — base-code semantics.
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.appointment.update).toHaveBeenCalled();
  });

  it("404s when the new vehicle does not exist in the business", async () => {
    stubAutoMember("Lada");
    mockPrisma.vehicle.findFirst.mockResolvedValue(null);
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { vehicleId: "v-new" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "vehicle_not_found", field: "vehicleId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("400s on an object vehicleId instead of silently clearing", async () => {
    stubAutoMember("Lada");
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { vehicleId: { id: "v1" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ field: "vehicleId" });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });

  it("400s when the updated vehicle belongs to a different contact", async () => {
    stubAutoMember("Lada");
    mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v2", contactId: "c2" });
    mockPrisma.vehicle.findUnique.mockResolvedValue({ id: "v2", contactId: "c2" });
    const app = await buildApp();
    apps.push(app);
    const res = await update(app, "ap1", { vehicleId: "v2" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "vehicle does not belong to contact",
      code: "vehicle_contact_mismatch",
      field: "vehicleId",
    });
    expect(mockPrisma.appointment.update).not.toHaveBeenCalled();
  });
});
