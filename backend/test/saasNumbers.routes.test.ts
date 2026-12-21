import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { findIncomingPhoneNumber, updateIncomingPhoneNumber } from "../src/twilio/client.js";
import { saasNumbersRoutes } from "../src/routes/saasNumbers.routes.js";
import { twilioRoutes } from "../src/routes/twilio.routes.js";

const SECRET = "test-secret";
const CALLMAX_SID = "ACcccccccccccccccccccccccccccccccc";
const CALLMAX_TOKEN = "c".repeat(32);
const POOL_SID = "PN" + "9".repeat(32);
const E164 = "+15552222222";

const cfg = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
  callmaxTwilio: { accountSid: CALLMAX_SID, authToken: CALLMAX_TOKEN },
} as unknown as Config;
const cfgNoPool = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
  callmaxTwilio: { accountSid: "", authToken: "" },
} as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    saasNumber: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    phoneNumber: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), delete: vi.fn() },
    agent: { updateMany: vi.fn() },
    carrierForwardCode: { findMany: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
vi.mock("../src/twilio/client.js", () => ({
  findIncomingPhoneNumber: vi.fn(),
  updateIncomingPhoneNumber: vi.fn(),
  TwilioApiError: class TwilioApiError extends Error {
    status: number;
    constructor(message: string, status = 502) {
      super(message);
      this.status = status;
    }
  },
}));
const findMock = vi.mocked(findIncomingPhoneNumber);
const updateMock = vi.mocked(updateIncomingPhoneNumber);

const token = signSession({ userId: "u1" }, SECRET, 3600);
const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length) await apps.pop()?.close(); });
beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.saasNumber.findUnique.mockResolvedValue(null);
  mockPrisma.saasNumber.findMany.mockResolvedValue([]);
  mockPrisma.saasNumber.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.saasNumber.update.mockResolvedValue({});
  mockPrisma.phoneNumber.findFirst.mockResolvedValue(null);
  mockPrisma.phoneNumber.findMany.mockResolvedValue([]);
  mockPrisma.phoneNumber.delete.mockResolvedValue({});
  mockPrisma.agent.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.carrierForwardCode.findMany.mockResolvedValue([]);
});

async function buildApp(config: Config = cfg) {
  const app = Fastify();
  apps.push(app);
  await app.register(cookie);
  await app.register(twilioRoutes, { config });
  await app.register(saasNumbersRoutes, { config });
  return app;
}
const auth = { cookie: `session=${token}` };

describe("GET /api/saas-numbers", () => {
  it("returns the pool with id/phoneNumber/label/status", async () => {
    mockPrisma.saasNumber.findMany.mockResolvedValue([
      { id: "sn1", phoneNumber: E164, label: null, status: "free", assignedUserId: null, createdAt: new Date() },
      { id: "sn2", phoneNumber: "+15553333333", label: "Row", status: "assigned", assignedUserId: "u1", createdAt: new Date() },
    ]);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/saas-numbers", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      pool: [
        { id: "sn1", phoneNumber: E164, label: null, status: "free", mine: false },
        { id: "sn2", phoneNumber: "+15553333333", label: "Row", status: "assigned", mine: true },
      ],
    });
  });
});

describe("POST /api/saas-numbers/:id/assign", () => {
  it("assigns a free number: reserves, sets our webhooks, creates callmax PhoneNumber", async () => {
    mockPrisma.saasNumber.findUnique.mockResolvedValue({ id: "sn1", phoneNumber: E164, status: "free" });
    findMock.mockResolvedValue({ sid: POOL_SID, phoneNumber: E164, friendlyName: "Pool #", voiceUrl: "https://old.example.com" });
    updateMock.mockResolvedValue(undefined);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-new" });
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/saas-numbers/sn1/assign", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ phoneNumberId: "pn-new", reused: false });
    expect(mockPrisma.saasNumber.updateMany).toHaveBeenCalledWith({
      where: { id: "sn1", OR: [{ status: "free" }, { status: "assigned", assignedUserId: "u1" }] },
      data: { status: "assigned", assignedUserId: "u1" },
    });
    expect(findMock).toHaveBeenCalledWith(cfg, CALLMAX_SID, CALLMAX_TOKEN, E164);
    expect(updateMock).toHaveBeenCalledWith(cfg, CALLMAX_SID, CALLMAX_TOKEN, POOL_SID, {
      voiceUrl: `${cfg.publicBaseUrl}/twilio/voice`,
      statusCallback: `${cfg.publicBaseUrl}/twilio/status`,
      voiceCallerIdLookup: false,
    });
    expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith({
      data: {
        userId: "u1", source: "callmax", saasNumberId: "sn1", phoneNumber: E164,
        twilioSid: POOL_SID, friendlyName: "Pool #", status: "active", callerNameLookup: false,
      },
    });
  });

  it("user already owns a PhoneNumber for that number → reuse it, no Twilio calls", async () => {
    mockPrisma.saasNumber.findUnique.mockResolvedValue({ id: "sn1", phoneNumber: E164, status: "assigned" });
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({ id: "pn-old", phoneNumber: E164 });
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/saas-numbers/sn1/assign", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ phoneNumberId: "pn-old", reused: true });
    expect(findMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    expect(mockPrisma.phoneNumber.create).not.toHaveBeenCalled();
  });

  it("number taken by another user → 409 taken, no Twilio calls", async () => {
    mockPrisma.saasNumber.findUnique.mockResolvedValue({ id: "sn1", phoneNumber: E164, status: "assigned" });
    mockPrisma.saasNumber.updateMany.mockResolvedValue({ count: 0 });
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/saas-numbers/sn1/assign", headers: auth });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "taken" });
    expect(findMock).not.toHaveBeenCalled();
  });

  it("number not in the callmax Twilio account → rollback to free, 400 not_in_account", async () => {
    mockPrisma.saasNumber.findUnique.mockResolvedValue({ id: "sn1", phoneNumber: E164, status: "free" });
    findMock.mockResolvedValue(null);
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/saas-numbers/sn1/assign", headers: auth });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "not_in_account" });
    expect(mockPrisma.saasNumber.update).toHaveBeenCalledWith({
      where: { id: "sn1" }, data: { status: "free", assignedUserId: null },
    });
  });

  it("Twilio webhook update fails → rollback to free, 502 twilio_error", async () => {
    mockPrisma.saasNumber.findUnique.mockResolvedValue({ id: "sn1", phoneNumber: E164, status: "free" });
    findMock.mockResolvedValue({ sid: POOL_SID, phoneNumber: E164, friendlyName: "Pool #", voiceUrl: "https://old.example.com" });
    updateMock.mockRejectedValue(new Error("twilio exploded"));
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/saas-numbers/sn1/assign", headers: auth });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ code: "twilio_error" });
    expect(mockPrisma.saasNumber.update).toHaveBeenCalledWith({
      where: { id: "sn1" }, data: { status: "free", assignedUserId: null },
    });
    expect(mockPrisma.phoneNumber.create).not.toHaveBeenCalled();
  });

  it("concurrent same-user assign: create P2002 re-reads own row → reused:true, no release", async () => {
    let findFirstCalls = 0;
    mockPrisma.saasNumber.findUnique.mockResolvedValue({ id: "sn1", phoneNumber: E164, status: "free" });
    mockPrisma.saasNumber.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.phoneNumber.findFirst.mockImplementation(async () => {
      findFirstCalls += 1;
      return findFirstCalls === 1 ? null : { id: "pn-existing", phoneNumber: E164 };
    });
    findMock.mockResolvedValue({ sid: POOL_SID, phoneNumber: E164, friendlyName: "Pool #", voiceUrl: "https://old.example.com" });
    updateMock.mockResolvedValue(undefined);
    mockPrisma.phoneNumber.create.mockRejectedValue({ code: "P2002" });
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/saas-numbers/sn1/assign", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ phoneNumberId: "pn-existing", reused: true });
    expect(findFirstCalls).toBe(2);
    expect(findMock).toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalled();
    expect(mockPrisma.phoneNumber.create).toHaveBeenCalled();
    // must NOT release the pool number — the number is live (owned by this tenant)
    expect(mockPrisma.saasNumber.update).not.toHaveBeenCalled();
  });

  it("CALLMAX_TWILIO_* missing → 400 pool_not_configured, no reservation churn", async () => {
    mockPrisma.saasNumber.findUnique.mockResolvedValue({ id: "sn1", phoneNumber: E164, status: "free" });
    const app = await buildApp(cfgNoPool);
    const res = await app.inject({ method: "POST", url: "/api/saas-numbers/sn1/assign", headers: auth });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: "pool_not_configured" });
    expect(mockPrisma.saasNumber.updateMany).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/phone-numbers/:id releases the pool", () => {
  it("callmax row delete → SaasNumber back to free", async () => {
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({ id: "pn1", userId: "u1", saasNumberId: "sn1" });
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/phone-numbers/pn1", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.saasNumber.update).toHaveBeenCalledWith({
      where: { id: "sn1" }, data: { status: "free", assignedUserId: null },
    });
    expect(mockPrisma.phoneNumber.delete).toHaveBeenCalledWith({ where: { id: "pn1" } });
  });

  it("own_twilio row delete → no pool touch", async () => {
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({ id: "pn2", userId: "u1", saasNumberId: null });
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/phone-numbers/pn2", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.saasNumber.update).not.toHaveBeenCalled();
    expect(mockPrisma.phoneNumber.delete).toHaveBeenCalledWith({ where: { id: "pn2" } });
  });
});

describe("GET /api/carrier-codes", () => {
  it("maps rows to carrier/codes/instructions", async () => {
    mockPrisma.carrierForwardCode.findMany.mockResolvedValue([
      { carrier: "Universal PSTN", codes: [{ code: "*72", kind: "all" }], instructions: "dial *72" },
    ]);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/carrier-codes", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ carriers: [{ carrier: "Universal PSTN", codes: [{ code: "*72", kind: "all" }], instructions: "dial *72" }] });
  });
});

describe("GET /api/phone-numbers exposes pool fields", () => {
  it("includes source and saasNumberId", async () => {
    mockPrisma.phoneNumber.findMany.mockResolvedValue([
      { id: "pn1", phoneNumber: E164, friendlyName: null, status: "active", twilioSid: POOL_SID, callerNameLookup: false, source: "callmax", saasNumberId: "sn1", twilioAccount: null },
    ]);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/phone-numbers", headers: auth });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { phoneNumbers: Array<{ source: string; saasNumberId: string | null }> };
    expect(body.phoneNumbers[0]).toMatchObject({ source: "callmax", saasNumberId: "sn1" });
  });
});
