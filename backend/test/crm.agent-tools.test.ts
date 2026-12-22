import { beforeEach, describe, expect, it, vi } from "vitest";
import { templateConfig } from "../src/crm/templates/index.js";

const { mockPrisma, mockContacts, mockAppointments } = vi.hoisted(() => ({
  mockPrisma: {
    agent: { findUnique: vi.fn() },
    agentPermission: { findUnique: vi.fn(), findMany: vi.fn() },
    agentToolExecution: { create: vi.fn() },
    business: { findUnique: vi.fn() },
    industryModule: { findMany: vi.fn() },
    contact: { findMany: vi.fn(), findFirst: vi.fn() },
    service: { findMany: vi.fn(), findFirst: vi.fn() },
    vehicle: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    employee: { findMany: vi.fn() },
    appointment: { findFirst: vi.fn() },
    activity: { create: vi.fn() },
  },
  mockContacts: { createContact: vi.fn() },
  mockAppointments: {
    createAppointment: vi.fn(),
    updateAppointment: vi.fn(),
    cancelAppointment: vi.fn(),
    listFreeSlots: vi.fn(),
  },
}));

vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
// Tool writes go through the shared CRM services, not straight to Prisma.
vi.mock("../src/crm/core/services/contacts.js", () => mockContacts);
vi.mock("../src/crm/core/services/appointments.js", () => mockAppointments);

import { executeCrmTool, type AgentRuntimeContext } from "../src/crm/core/agent/tools/executor.js";

const ctx: AgentRuntimeContext = {
  agentId: "a1",
  businessId: "b1",
  callId: "call1",
  correlationId: "corr1",
  principal: { kind: "agent", id: "a1" },
};

const businessRow = {
  id: "b1",
  name: "My salon",
  industry: "beauty_salon",
  config: templateConfig("beauty_salon", "UTC"),
  planId: "default",
  businessModules: [
    { moduleKey: "contacts", enabled: true },
    { moduleKey: "staff", enabled: true },
    { moduleKey: "services", enabled: true },
    { moduleKey: "appointments", enabled: true },
    { moduleKey: "vehicles", enabled: true },
  ],
  plan: {
    modules: [
      { moduleKey: "contacts" },
      { moduleKey: "staff" },
      { moduleKey: "services" },
      { moduleKey: "appointments" },
      { moduleKey: "vehicles" },
    ],
  },
};

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockContacts.createContact.mockReset();
  mockAppointments.createAppointment.mockReset();
  mockAppointments.updateAppointment.mockReset();
  mockAppointments.cancelAppointment.mockReset();
  mockAppointments.listFreeSlots.mockReset();

  mockPrisma.agent.findUnique.mockResolvedValue({
    id: "a1", userId: "u1", status: "active", businessId: "b1",
  });
  mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "create_contact" });
  mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "create_contact" }]);
  mockPrisma.agentToolExecution.create.mockResolvedValue({ id: "exec1" });
  mockPrisma.business.findUnique.mockResolvedValue(businessRow);
  mockPrisma.industryModule.findMany.mockResolvedValue([
    { moduleKey: "contacts" },
    { moduleKey: "staff" },
    { moduleKey: "services" },
    { moduleKey: "appointments" },
    { moduleKey: "vehicles" },
  ]);
});

describe("executeCrmTool - authorization", () => {
  it("denies an unknown tool", async () => {
    const result = await executeCrmTool(ctx, { tool: "drop_tables" as never, input: {} });
    expect(result).toEqual({ ok: false, error: "unknown_tool" });
    expect(mockContacts.createContact).not.toHaveBeenCalled();
  });

  it("denies an inactive agent", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({ id: "a1", userId: "u1", status: "draft", businessId: "b1" });
    const result = await executeCrmTool(ctx, { tool: "create_contact", input: { name: "Dana", phone: "+15551234567" } });
    expect(result).toEqual({ ok: false, error: "agent_not_active" });
    expect(mockContacts.createContact).not.toHaveBeenCalled();
  });

  it("denies an unassigned agent", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({ id: "a1", userId: "u1", status: "active", businessId: null });
    const result = await executeCrmTool(ctx, { tool: "create_contact", input: { name: "Dana", phone: "+15551234567" } });
    expect(result).toEqual({ ok: false, error: "agent_not_bound" });
    expect(mockContacts.createContact).not.toHaveBeenCalled();
  });

  it("denies an agent rebound to another business", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({ id: "a1", userId: "u1", status: "active", businessId: "b2" });
    const result = await executeCrmTool(ctx, { tool: "create_contact", input: { name: "Dana", phone: "+15551234567" } });
    expect(result).toEqual({ ok: false, error: "agent_not_bound" });
    expect(mockContacts.createContact).not.toHaveBeenCalled();
  });

  it("denies a tool that is not granted", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue(null);
    const result = await executeCrmTool(ctx, { tool: "create_contact", input: { name: "Dana", phone: "+15551234567" } });
    expect(result).toEqual({ ok: false, error: "not_granted" });
    expect(mockContacts.createContact).not.toHaveBeenCalled();
  });

  it("denies a tool whose module is disabled for the business", async () => {
    mockPrisma.business.findUnique.mockResolvedValue({
      ...businessRow,
      businessModules: businessRow.businessModules.map((m) =>
        m.moduleKey === "contacts" ? { moduleKey: m.moduleKey, enabled: false } : m,
      ),
    });
    const result = await executeCrmTool(ctx, { tool: "create_contact", input: { name: "Dana", phone: "+15551234567" } });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("module_denied:disabled");
    expect(mockContacts.createContact).not.toHaveBeenCalled();
  });

  it("denies a tool whose module is not compatible with the industry", async () => {
    mockPrisma.industryModule.findMany.mockResolvedValue([{ moduleKey: "services" }]);
    const result = await executeCrmTool(ctx, { tool: "create_contact", input: { name: "Dana", phone: "+15551234567" } });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("module_denied:incompatible");
    expect(mockContacts.createContact).not.toHaveBeenCalled();
  });

  it("rejects an LLM-supplied foreign businessId", async () => {
    const result = await executeCrmTool(ctx, { tool: "list_contacts", input: { businessId: "b2" } });
    expect(result).toEqual({ ok: false, error: "foreign_scope" });
    expect(mockPrisma.contact.findMany).not.toHaveBeenCalled();
  });

  it("rejects a record id from another business", async () => {
    mockPrisma.appointment.findFirst.mockResolvedValue(null);
    const result = await executeCrmTool(ctx, {
      tool: "reschedule_appointment",
      input: { appointmentId: "ap-foreign", startsAt: "2026-12-12T10:00:00.000Z" },
    });
    expect(result).toEqual({ ok: false, error: "not_found" });
    expect(mockAppointments.updateAppointment).not.toHaveBeenCalled();
  });

  it("grants a listed tool without consulting BusinessMember roles", async () => {
    mockContacts.createContact.mockResolvedValue({ ok: true, value: { id: "c1", name: "Dana", phone: "+15551234567" } });
    // There is no businessMember mock at all: a membership lookup would throw.
    const result = await executeCrmTool(ctx, { tool: "create_contact", input: { firstName: "Dana", phone: "+15551234567" } });
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ contact: { id: "c1", name: "Dana", phone: "+15551234567" } });
  });
});

describe("executeCrmTool - trusted scope and delegation", () => {
  it("scopes contact creation to the trusted business and the agent principal", async () => {
    mockContacts.createContact.mockResolvedValue({ ok: true, value: { id: "c1", name: "Dana", phone: "+15551234567" } });
    await executeCrmTool(ctx, { tool: "create_contact", input: { firstName: "Dana", phone: "+15551234567" } });
    expect(mockContacts.createContact).toHaveBeenCalledWith({
      businessId: "b1",
      actor: { kind: "agent", id: "a1" },
      firstName: "Dana",
      lastName: undefined,
      phone: "+15551234567",
      note: null,
    }, undefined);
  });

  it("ignores a businessId in the input that matches the trusted one", async () => {
    mockPrisma.contact.findMany.mockResolvedValue([]);
    const result = await executeCrmTool(ctx, { tool: "list_contacts", input: { businessId: "b1" } });
    expect(result.ok).toBe(true);
    expect(mockPrisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { businessId: "b1" },
    }));
  });

  it("creates appointments through the shared service with source=agent", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "create_appointment" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "create_appointment" }]);
    mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
    mockPrisma.service.findFirst.mockResolvedValue({ id: "s1", durationMinutes: 30 });
    mockAppointments.createAppointment.mockResolvedValue({
      ok: true,
      value: {
        id: "ap1",
        startsAt: new Date("2026-12-12T10:00:00.000Z"),
        endsAt: new Date("2026-12-12T10:30:00.000Z"),
        status: "booked",
      },
    });
    const result = await executeCrmTool(ctx, {
      tool: "create_appointment",
      input: { contactId: "c1", serviceId: "s1", startsAt: "2026-12-12T10:00:00.000Z" },
    });
    expect(result.ok).toBe(true);
    expect(mockAppointments.createAppointment).toHaveBeenCalledWith(expect.objectContaining({
      businessId: "b1",
      actor: { kind: "agent", id: "a1" },
      source: "agent",
      body: expect.objectContaining({
        contactId: "c1",
        serviceId: "s1",
        status: "booked",
        endsAt: new Date("2026-12-12T10:30:00.000Z"),
      }),
    }), undefined);
  });

  it("maps a shared-service rejection to a denied result", async () => {
    mockAppointments.createAppointment.mockResolvedValue({
      ok: false,
      error: { status: 409, error: "slot taken", code: "slot_taken", field: "startsAt" },
    });
    mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
    const result = await executeCrmTool(ctx, {
      tool: "create_appointment",
      input: { contactId: "c1", startsAt: "2026-12-12T10:00:00.000Z", endsAt: "2026-12-12T10:30:00.000Z" },
    });
    expect(result).toEqual({ ok: false, error: "slot_taken" });
  });

  it("cancels an appointment through the shared service", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "cancel_appointment" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "cancel_appointment" }]);
    mockPrisma.appointment.findFirst.mockResolvedValue({ id: "ap1" });
    mockAppointments.cancelAppointment.mockResolvedValue({ ok: true, value: { id: "ap1", status: "cancelled" } });
    const result = await executeCrmTool(ctx, { tool: "cancel_appointment", input: { appointmentId: "ap1" } });
    expect(result.ok).toBe(true);
    expect(mockAppointments.cancelAppointment).toHaveBeenCalledWith({
      businessId: "b1",
      actor: { kind: "agent", id: "a1" },
      id: "ap1",
    }, undefined);
  });

  it("reads vehicles scoped to the trusted business", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "get_vehicle" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "get_vehicle" }]);
    mockPrisma.vehicle.findMany.mockResolvedValue([{ id: "v1", make: "Toyota", model: "Corolla", plate: "AA123" }]);
    const result = await executeCrmTool(ctx, { tool: "get_vehicle", input: { plate: "AA123" } });
    expect(result.ok).toBe(true);
    expect(mockPrisma.vehicle.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { businessId: "b1", plate: "AA123" },
    }));
  });

  it("lists employees with availability derived from service bindings", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "list_employees" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "list_employees" }]);
    mockPrisma.employee.findMany.mockResolvedValue([
      { id: "e1", name: "Anna", services: [{ serviceId: "s1" }] },
      { id: "e2", name: "Ivan", services: [] },
    ]);
    const result = await executeCrmTool(ctx, { tool: "list_employees", input: {} });
    expect(result).toEqual({ ok: true, data: { employees: [
      { id: "e1", name: "Anna", available: true, serviceIds: ["s1"] },
      { id: "e2", name: "Ivan", available: false, serviceIds: [] },
    ] } });
    expect(mockPrisma.employee.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { businessId: "b1" },
    }));
  });
});

describe("executeCrmTool - get_business_hours", () => {
  it("reports a closed date as closed with no intervals", async () => {
    const config = templateConfig("beauty_salon", "UTC");
    config.schedule.closedDates = [{ date: "2026-01-01", note: "New Year" }];
    mockPrisma.business.findUnique.mockResolvedValue({ ...businessRow, config });
    const result = await executeCrmTool(ctx, { tool: "get_business_hours", input: { date: "2026-01-01" } });
    expect(result).toEqual({
      ok: true,
      data: {
        timezone: "UTC",
        days: [{ date: "2026-01-01", weekday: "thu", closed: true, intervals: [] }],
      },
    });
  });

  it("returns open intervals for a working day", async () => {
    const result = await executeCrmTool(ctx, { tool: "get_business_hours", input: { date: "2026-12-18" } });
    expect(result).toEqual({
      ok: true,
      data: {
        timezone: "UTC",
        days: [{ date: "2026-12-18", weekday: "fri", closed: false, intervals: [{ start: "09:00", end: "18:00" }] }],
      },
    });
  });

  it("honours a per-day override inside a date range", async () => {
    const config = templateConfig("beauty_salon", "UTC");
    config.schedule.dayOverrides = { sat: { openTime: "10:00", closeTime: "15:00" } };
    mockPrisma.business.findUnique.mockResolvedValue({ ...businessRow, config });
    const result = await executeCrmTool(ctx, {
      tool: "get_business_hours",
      input: { from: "2026-12-18", to: "2026-12-19" },
    });
    expect(result).toEqual({
      ok: true,
      data: {
        timezone: "UTC",
        days: [
          { date: "2026-12-18", weekday: "fri", closed: false, intervals: [{ start: "09:00", end: "18:00" }] },
          { date: "2026-12-19", weekday: "sat", closed: false, intervals: [{ start: "10:00", end: "15:00" }] },
        ],
      },
    });
  });

  it("returns seven days starting from today in the business timezone when no dates are given", async () => {
    const result = await executeCrmTool(ctx, { tool: "get_business_hours", input: {} });
    const days = (result.data as { days: { date: string }[] }).days;
    expect(days).toHaveLength(7);
    expect(new Set(days.map((day) => day.date)).size).toBe(7);
  });

  it("denies the tool when it is not granted", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue(null);
    const result = await executeCrmTool(ctx, { tool: "get_business_hours", input: { date: "2026-12-18" } });
    expect(result).toEqual({ ok: false, error: "not_granted" });
  });

  it("treats an unregistered tool name as unknown", async () => {
    const result = await executeCrmTool(ctx, { tool: "get_business_hours_extra" as never, input: {} });
    expect(result).toEqual({ ok: false, error: "unknown_tool" });
  });
});

describe("executeCrmTool - get_business", () => {
  it("returns the beauty business identity without makes", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "get_business" });
    const result = await executeCrmTool(ctx, { tool: "get_business", input: {} });
    expect(result).toEqual({
      ok: true,
      data: { business: { id: "b1", name: "My salon", industry: "beauty_salon" } },
    });
  });

  it("returns the auto business makes from the template businessInfo", async () => {
    const config = templateConfig("auto_service", "UTC");
    (config as { makes?: unknown }).makes = ["Toyota"];
    (config as { fuelTypes?: unknown }).fuelTypes = ["Gasoline"];
    mockPrisma.business.findUnique.mockResolvedValue({ ...businessRow, industry: "auto_service", config });
    const result = await executeCrmTool(ctx, { tool: "get_business", input: {} });
    expect(result).toEqual({
      ok: true,
      data: { business: { id: "b1", name: "My salon", industry: "auto_service", makes: ["Toyota"], fuelTypes: ["Gasoline"] } },
    });
  });

  it("returns an empty makes array when the auto config has none", async () => {
    const config = templateConfig("auto_service", "UTC");
    delete (config as { makes?: unknown }).makes;
    delete (config as { fuelTypes?: unknown }).fuelTypes;
    mockPrisma.business.findUnique.mockResolvedValue({ ...businessRow, industry: "auto_service", config });
    const result = await executeCrmTool(ctx, { tool: "get_business", input: {} });
    expect(result).toEqual({
      ok: true,
      data: { business: { id: "b1", name: "My salon", industry: "auto_service", makes: [], fuelTypes: [] } },
    });
  });
});

describe("executeCrmTool - vehicles", () => {
  it("create_vehicle rejects an unserviced make", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "create_vehicle" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "create_vehicle" }]);
    const config = templateConfig("auto_service", "UTC");
    (config as { makes?: unknown }).makes = ["Toyota"];
    mockPrisma.business.findUnique.mockResolvedValue({ ...businessRow, industry: "auto_service", config });
    const result = await executeCrmTool(ctx, {
      tool: "create_vehicle",
      input: { contactId: "c1", make: "Ford", model: "F-150", fuel: "Gasoline" },
    });
    expect(result).toEqual({ ok: false, error: "vehicle_make_not_serviceable" });
    expect(mockPrisma.vehicle.create).not.toHaveBeenCalled();
  });

  it("create_vehicle rejects an unserviced fuel type", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "create_vehicle" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "create_vehicle" }]);
    const config = templateConfig("auto_service", "UTC");
    (config as { fuelTypes?: unknown }).fuelTypes = ["Gasoline"];
    mockPrisma.business.findUnique.mockResolvedValue({ ...businessRow, industry: "auto_service", config });
    const result = await executeCrmTool(ctx, {
      tool: "create_vehicle",
      input: { contactId: "c1", make: "Toyota", model: "Corolla", fuel: "Diesel" },
    });
    expect(result).toEqual({ ok: false, error: "vehicle_fuel_not_serviceable" });
    expect(mockPrisma.vehicle.create).not.toHaveBeenCalled();
  });

  it("update_vehicle rejects an unserviced fuel type", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "update_vehicle" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "update_vehicle" }]);
    const config = templateConfig("auto_service", "UTC");
    (config as { fuelTypes?: unknown }).fuelTypes = ["Gasoline"];
    mockPrisma.business.findUnique.mockResolvedValue({ ...businessRow, industry: "auto_service", config });
    mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1", make: "Toyota", model: "Corolla", fuel: "Gasoline", plate: null });
    const result = await executeCrmTool(ctx, { tool: "update_vehicle", input: { vehicleId: "v1", fuel: "Diesel" } });
    expect(result).toEqual({ ok: false, error: "vehicle_fuel_not_serviceable" });
    expect(mockPrisma.vehicle.update).not.toHaveBeenCalled();
  });

  it("update_vehicle records a vehicle.updated activity", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "update_vehicle" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "update_vehicle" }]);
    mockPrisma.vehicle.findFirst.mockResolvedValue({ id: "v1", make: "Toyota", model: "Corolla", plate: "AA123" });
    mockPrisma.vehicle.update.mockResolvedValue({ id: "v1", make: "Toyota", model: "Camry", plate: "AA123" });
    mockPrisma.activity.create.mockResolvedValue({ id: "act1" });
    const result = await executeCrmTool(ctx, { tool: "update_vehicle", input: { vehicleId: "v1", model: "Camry" } });
    expect(result.ok).toBe(true);
    expect(mockPrisma.vehicle.update).toHaveBeenCalledWith({
      where: { id: "v1", businessId: "b1" },
      data: { model: "Camry" },
    });
    expect(mockPrisma.activity.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ eventType: "vehicle.updated" }) }),
    );
  });
});

describe("executeCrmTool - audit trail", () => {
  it("logs a denied execution", async () => {
    mockPrisma.agentPermission.findUnique.mockResolvedValue(null);
    await executeCrmTool(ctx, { tool: "create_contact", input: { name: "Dana" } });
    expect(mockPrisma.agentToolExecution.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "b1",
        agentId: "a1",
        callId: "call1",
        toolName: "create_contact",
        correlationId: "corr1",
        status: "denied",
        errorClass: "not_granted",
      }),
    });
  });

  it("logs a successful execution with a safe input summary", async () => {
    mockContacts.createContact.mockResolvedValue({ ok: true, value: { id: "c1", name: "Dana", phone: "+15551234567" } });
    await executeCrmTool(ctx, {
      tool: "create_contact",
      input: { name: "Dana", phone: "+15551234567", token: "secret-value", transcriptText: "words" },
    });
    const data = mockPrisma.agentToolExecution.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.status).toBe("ok");
    expect(data.inputSummary).toEqual({ name: "Dana", phone: "+15551234567" });
  });
});