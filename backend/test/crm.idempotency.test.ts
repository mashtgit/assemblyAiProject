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
    appointment: { findFirst: vi.fn() },
    agentIdempotencyKey: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    outboxEvent: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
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
vi.mock("../src/crm/services/contacts.js", () => mockContacts);
vi.mock("../src/crm/services/appointments.js", () => mockAppointments);

import { executeCrmTool, type AgentRuntimeContext } from "../src/crm/agent/tools/executor.js";
import { withIdempotency } from "../src/crm/services/idempotency.js";
import { enqueueOutbox, runOutboxAttempt } from "../src/crm/services/outbox.js";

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
    { moduleKey: "appointments", enabled: true },
  ],
  plan: {
    modules: [{ moduleKey: "contacts" }, { moduleKey: "appointments" }],
  },
};

const input = { name: "Dana", phone: "+15551234567" };

/** Captures the requestHash the implementation computed for the first run. */
function capturedHash(): string {
  const call = mockPrisma.agentIdempotencyKey.create.mock.calls[0]?.[0] as
    | { data: { requestHash: string } }
    | undefined;
  if (!call) throw new Error("agentIdempotencyKey.create was never called");
  return call.data.requestHash;
}

function completedRow(hash: string, result: unknown) {
  return {
    principalType: "agent",
    principalId: "a1",
    action: "create_contact",
    idempotencyKey: "k1",
    requestHash: hash,
    status: "completed",
    result,
  };
}

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue;
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockContacts.createContact.mockReset();
  mockAppointments.createAppointment.mockReset();
  mockAppointments.updateAppointment.mockReset();
  mockAppointments.cancelAppointment.mockReset();
  mockAppointments.listFreeSlots.mockReset();

  // tx callback runs against the same mock client (structural tx proof).
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) =>
    fn(mockPrisma),
  );

  mockPrisma.agent.findUnique.mockResolvedValue({
    id: "a1", userId: "u1", status: "active", businessId: "b1",
  });
  mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "create_contact" });
  mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "create_contact" }]);
  mockPrisma.agentToolExecution.create.mockResolvedValue({ id: "exec1" });
  mockPrisma.business.findUnique.mockResolvedValue(businessRow);
  mockPrisma.industryModule.findMany.mockResolvedValue([
    { moduleKey: "contacts" },
    { moduleKey: "appointments" },
  ]);
  mockPrisma.agentIdempotencyKey.create.mockResolvedValue({ id: "ik1" });
  mockPrisma.agentIdempotencyKey.update.mockResolvedValue({ id: "ik1" });
});

describe("withIdempotency - dedupe", () => {
  it("returns the stored result without repeating the mutation after a success", async () => {
    const fn = vi.fn().mockResolvedValue({ ok: true, value: 42 });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);

    const first = await withIdempotency(ctx, "create_contact", "k1", input, fn);
    expect(first).toEqual({ outcome: { ok: true, value: 42 }, idempotent: false });

    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(
      completedRow(capturedHash(), { ok: true, value: 42 }),
    );
    const second = await withIdempotency(ctx, "create_contact", "k1", input, fn);

    expect(second).toEqual({ outcome: { ok: true, value: 42 }, idempotent: true });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(mockPrisma.agentIdempotencyKey.create).toHaveBeenCalledTimes(1);
  });

  it("returns the committed result on a retry after a lost response (timeout after commit)", async () => {
    const fn = vi.fn().mockResolvedValue({ ok: true, value: "committed" });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);

    // The first call commits, but the caller never sees the response.
    await withIdempotency(ctx, "create_contact", "k1", input, fn);
    const stored = (
      mockPrisma.agentIdempotencyKey.update.mock.calls[0][0] as { data: { result: unknown } }
    ).data.result;

    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(completedRow(capturedHash(), stored));
    const retry = await withIdempotency(ctx, "create_contact", "k1", input, fn);

    expect(retry).toEqual({ outcome: { ok: true, value: "committed" }, idempotent: true });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("rejects the same key with a different payload as a conflict", async () => {
    const fn = vi.fn();
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(
      completedRow("hash-of-a-different-payload", { ok: true }),
    );

    await expect(
      withIdempotency(ctx, "create_contact", "k1", { name: "Someone else" }, fn),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(fn).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("hashes the payload independent of key order", async () => {
    const fn = vi.fn().mockResolvedValue({ ok: true });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);
    await withIdempotency(ctx, "create_contact", "k1", { a: 1, b: 2 }, fn);

    // Same logical payload, different key order must replay, not conflict.
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(
      completedRow(capturedHash(), { ok: true }),
    );
    const replay = await withIdempotency(ctx, "create_contact", "k1", { b: 2, a: 1 }, fn);

    expect(replay.idempotent).toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("replays the winner's stored result when a concurrent insert loses the unique race", async () => {
    const fn = vi.fn().mockResolvedValue({ ok: true, value: "winner-ran-once" });
    // The losing tx computed the same payload hash before hitting P2002.
    let winnerHash = "";
    mockPrisma.agentIdempotencyKey.create.mockImplementationOnce(async (args: { data: { requestHash: string } }) => {
      winnerHash = args.data.requestHash;
      throw { code: "P2002" };
    });
    // Fast path misses, the insert inside the tx hits the unique constraint.
    mockPrisma.agentIdempotencyKey.findUnique
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async () =>
        completedRow(winnerHash, { ok: true, value: "winner-ran-once" }),
      );

    const replay = await withIdempotency(ctx, "create_contact", "k1", input, fn);

    expect(replay.idempotent).toBe(true);
    expect(replay.outcome).toEqual({ ok: true, value: "winner-ran-once" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("leaves no completed row when the operation fails, so an explicit retry re-executes", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce({ ok: true, value: "second-attempt" });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);

    await expect(withIdempotency(ctx, "create_contact", "k1", input, fn)).rejects.toThrow("db down");
    expect(mockPrisma.agentIdempotencyKey.update).not.toHaveBeenCalled();

    const retry = await withIdempotency(ctx, "create_contact", "k1", input, fn);
    expect(retry).toEqual({ outcome: { ok: true, value: "second-attempt" }, idempotent: false });
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("withIdempotency - atomicity with the outbox", () => {
  it("runs the mutation and the outbox enqueue inside one transaction", async () => {
    let inTx = false;
    const observed: boolean[] = [];
    const fn = vi.fn(async (tx: typeof mockPrisma) => {
      await enqueueOutbox(tx, { businessId: "b1", topic: "appointment_reminder", payload: { id: "ap1" } });
      observed.push(inTx);
      return { ok: true };
    });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);
    mockPrisma.$transaction.mockImplementation(async (cb: (tx: typeof mockPrisma) => unknown) => {
      inTx = true;
      try {
        return await cb(mockPrisma);
      } finally {
        inTx = false;
      }
    });

    await withIdempotency(ctx, "create_appointment", "k1", input, fn);

    expect(observed).toEqual([true]);
    expect(mockPrisma.outboxEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ topic: "appointment_reminder", status: "pending", attempts: 0 }),
    });
    expect(mockPrisma.agentIdempotencyKey.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "completed" }) }),
    );
  });

  it("does not complete the idempotency row when the mutation fails after an outbox enqueue", async () => {
    const fn = vi.fn(async (tx: typeof mockPrisma) => {
      await enqueueOutbox(tx, { topic: "notify", payload: {} });
      throw new Error("mutation failed");
    });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);

    await expect(withIdempotency(ctx, "create_contact", "k1", input, fn)).rejects.toThrow(
      "mutation failed",
    );
    expect(mockPrisma.agentIdempotencyKey.update).not.toHaveBeenCalled();
    // Rollback of both rows is Prisma-guaranteed inside one $transaction.
  });
});

describe("outbox - durable retry state", () => {
  it("persists attempts, error and the next attempt time when a delivery fails", async () => {
    mockPrisma.outboxEvent.findUnique.mockResolvedValue({
      id: "o1", status: "pending", attempts: 0, nextAttemptAt: new Date(), lastError: null,
    });
    const deliver = vi.fn().mockRejectedValue(new Error("sms provider down"));

    await expect(runOutboxAttempt("o1", deliver)).rejects.toThrow("sms provider down");

    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "o1" },
        data: expect.objectContaining({
          attempts: 1,
          lastError: "sms provider down",
          status: "pending",
          nextAttemptAt: expect.any(Date),
        }),
      }),
    );
    const data = mockPrisma.outboxEvent.update.mock.calls[0][0].data as { nextAttemptAt: Date };
    expect(data.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("marks the event delivered when the attempt succeeds", async () => {
    mockPrisma.outboxEvent.findUnique.mockResolvedValue({
      id: "o1", status: "pending", attempts: 0, nextAttemptAt: new Date(), lastError: null,
    });
    const deliver = vi.fn().mockResolvedValue(undefined);

    await runOutboxAttempt("o1", deliver);

    expect(deliver).toHaveBeenCalledTimes(1);
    expect(mockPrisma.outboxEvent.update).toHaveBeenCalledWith({
      where: { id: "o1" },
      data: expect.objectContaining({ status: "delivered", attempts: 1, lastError: null }),
    });
  });
});

describe("executeCrmTool - idempotent writes", () => {
  it("does not repeat the mutation for a retried create_contact with the same key and payload", async () => {
    mockContacts.createContact.mockResolvedValue({ ok: true, value: { id: "c1", name: "Dana", phone: "+15551234567" } });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);

    const first = await executeCrmTool(ctx, { tool: "create_contact", input, idempotencyKey: "k1" });
    expect(first.ok).toBe(true);

    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(
      completedRow(capturedHash(), first),
    );
    const second = await executeCrmTool(ctx, { tool: "create_contact", input, idempotencyKey: "k1" });

    expect(second.ok).toBe(true);
    expect(second.idempotent).toBe(true);
    expect(second.data).toEqual(first.data);
    expect(mockContacts.createContact).toHaveBeenCalledTimes(1);
    expect(mockPrisma.agentIdempotencyKey.create).toHaveBeenCalledTimes(1);
  });

  it("audits every attempt even when the second one is an idempotent replay", async () => {
    mockContacts.createContact.mockResolvedValue({ ok: true, value: { id: "c1", name: "Dana", phone: "+15551234567" } });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);

    const first = await executeCrmTool(ctx, { tool: "create_contact", input, idempotencyKey: "k1" });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(
      completedRow(capturedHash(), first),
    );
    await executeCrmTool(ctx, { tool: "create_contact", input, idempotencyKey: "k1" });

    expect(mockPrisma.agentToolExecution.create).toHaveBeenCalledTimes(2);
    expect(mockPrisma.agentToolExecution.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ toolName: "create_contact", status: "ok", errorClass: null }),
    });
    expect(mockPrisma.agentIdempotencyKey.create).toHaveBeenCalledTimes(1);
  });

  it("does not create a duplicate booking when a concurrent same-key call loses the unique race", async () => {
    mockAppointments.createAppointment.mockResolvedValue({ ok: true, value: { id: "ap1" } });
    mockPrisma.contact.findFirst.mockResolvedValue({ id: "c1" });
    mockPrisma.agentPermission.findUnique.mockResolvedValue({ agentId: "a1", action: "create_appointment" });
    mockPrisma.agentPermission.findMany.mockResolvedValue([{ agentId: "a1", action: "create_appointment" }]);
    let winnerHash = "";
    mockPrisma.agentIdempotencyKey.create.mockImplementationOnce(async (args: { data: { requestHash: string } }) => {
      winnerHash = args.data.requestHash;
      throw { code: "P2002" };
    });
    mockPrisma.agentIdempotencyKey.findUnique
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async () =>
        completedRow(winnerHash, { ok: true, data: { appointment: { id: "ap1" } } }),
      );

    const result = await executeCrmTool(ctx, {
      tool: "create_appointment",
      input: { contactId: "c1", startsAt: "2026-12-12T10:00:00.000Z" },
      idempotencyKey: "k1",
    });

    expect(result.ok).toBe(true);
    expect(result.idempotent).toBe(true);
    expect(mockAppointments.createAppointment).not.toHaveBeenCalled();
    expect(mockPrisma.agentIdempotencyKey.create).toHaveBeenCalledTimes(1);
  });

  it("conflicts when the same key arrives with a different payload", async () => {
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(
      completedRow("hash-of-another-payload", { ok: true }),
    );

    const result = await executeCrmTool(ctx, {
      tool: "create_contact",
      input: { name: "Someone else", phone: "+15550000000" },
      idempotencyKey: "k1",
    });

    expect(result).toEqual({ ok: false, error: "idempotency_conflict" });
    expect(mockContacts.createContact).not.toHaveBeenCalled();
    expect(mockPrisma.agentToolExecution.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "denied", errorClass: "idempotency_conflict" }),
    });
  });

  it("passes the transaction client to the shared service so the mutation commits with the dedupe row", async () => {
    mockContacts.createContact.mockResolvedValue({ ok: true, value: { id: "c1" } });
    mockPrisma.agentIdempotencyKey.findUnique.mockResolvedValue(null);

    await executeCrmTool(ctx, { tool: "create_contact", input, idempotencyKey: "k1" });

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockContacts.createContact).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: "b1", name: "Dana" }),
      mockPrisma,
    );
    expect(mockPrisma.agentIdempotencyKey.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "completed" }) }),
    );
  });

  it("keeps the no-key path unchanged: no idempotency row, direct execution", async () => {
    mockContacts.createContact.mockResolvedValue({ ok: true, value: { id: "c1" } });

    const result = await executeCrmTool(ctx, { tool: "create_contact", input });

    expect(result.ok).toBe(true);
    expect(result.idempotent).toBeUndefined();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.agentIdempotencyKey.create).not.toHaveBeenCalled();
    expect(mockContacts.createContact).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: "b1" }),
      undefined,
    );
  });
});
