import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { ValidationError } from "../src/validators/twilio.js";
import { liveCheckTwilioCreds } from "../src/validators/twilio.js";
import { twilioRoutes } from "../src/routes/twilio.routes.js";

const SECRET = "test-secret";
const cfg = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
} as unknown as Config;

const SUB_SID = "ACbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SUB_TOKEN = "5".repeat(32);
const PN_SID = "PN" + "c".repeat(32);
const E164 = "+15551111111";
// ponytail: mask format fixed here — sid.slice(0,6) + "…****" (matches plan "ACxxxx…****").
const MASKED = "ACbbbb…****";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    phoneNumber: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    twilioAccount: { findMany: vi.fn(), upsert: vi.fn() },
    agent: { updateMany: vi.fn() },
    saasNumber: { update: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
vi.mock("../src/validators/twilio.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/validators/twilio.js")>();
  return { ...orig, liveCheckTwilioCreds: vi.fn() };
});
const liveCheckMock = vi.mocked(liveCheckTwilioCreds);

const token = signSession({ userId: "u1" }, SECRET, 3600);
const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length) await apps.pop()?.close(); });
beforeEach(() => {
  vi.clearAllMocks();
  liveCheckMock.mockResolvedValue(undefined);
  mockPrisma.phoneNumber.findFirst.mockResolvedValue(null);
  mockPrisma.phoneNumber.findMany.mockResolvedValue([]);
  mockPrisma.twilioAccount.findMany.mockResolvedValue([]);
});

async function buildApp() {
  const app = Fastify();
  apps.push(app);
  await app.register(cookie);
  await app.register(twilioRoutes, { config: cfg });
  return app;
}

function inject(app: FastifyInstance, body: unknown) {
  return app.inject({
    method: "POST", url: "/api/phone-numbers",
    headers: { cookie: `session=${token}`, "content-type": "application/json" },
    payload: body,
  });
}

// ponytail: fetch mock routes by method — GET list = findIncomingPhoneNumber, POST = updateIncomingPhoneNumber.
function mockTwilioFind(remote: unknown) {
  const fetchMock = vi.fn().mockImplementation(async (_url: unknown, init?: { method?: string }) => {
    if (init?.method === "POST") {
      return new Response(JSON.stringify({
        sid: PN_SID, phone_number: E164, voice_url: `${cfg.publicBaseUrl}/twilio/voice`,
        status_callback: null, voice_caller_id_lookup: true, friendly_name: "Sub number",
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ incoming_phone_numbers: remote }), { status: 200 });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}
function unmockFetch() { (globalThis as { fetch?: unknown }).fetch = undefined; }

const REMOTE_HIT = [{
  sid: PN_SID, phone_number: E164, voice_url: `${cfg.publicBaseUrl}/twilio/voice`,
  status_callback: null, voice_caller_id_lookup: false, friendly_name: "Sub number",
}];

describe("POST /api/phone-numbers single-add", () => {
  it("single add with sub creds upserts account and links number (200 ok)", async () => {
    const fetchMock = mockTwilioFind(REMOTE_HIT);
    mockPrisma.twilioAccount.upsert.mockResolvedValue({
      id: "sub-id", userId: "u1", accountSid: SUB_SID,
    });
    mockPrisma.phoneNumber.create.mockResolvedValue({
      id: "pn1", phoneNumber: E164, twilioSid: PN_SID,
    });
    try {
      const app = await buildApp();
      // ponytail: surrounding whitespace/newlines + formatted number must be trimmed/normalized, not rejected.
      const res = await inject(app, {
        phoneNumber: " +1 (555) 111-1111 ",
        accountSid: ` ${SUB_SID}\n`, authToken: ` ${SUB_TOKEN} `,
        callerNameLookup: true,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { result: { id: string; phoneNumber: string; twilioSid: string; accountSidMasked: string; status: string } };
      expect(body.result).toMatchObject({
        id: "pn1", phoneNumber: E164, twilioSid: PN_SID, accountSidMasked: MASKED, status: "ok",
      });
      expect(JSON.stringify(body)).not.toContain(SUB_TOKEN);
      expect(mockPrisma.twilioAccount.upsert).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId_accountSid: { userId: "u1", accountSid: SUB_SID } },
      }));
      expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ twilioAccountId: "sub-id", phoneNumber: E164 }),
      }));
      expect(fetchMock).toHaveBeenCalled();
    } finally { unmockFetch(); }
  });

  it("wrong sub token → 401, existing row NOT overwritten, no Twilio find", async () => {
    liveCheckMock.mockRejectedValueOnce(
      new ValidationError("authToken", "invalid_credentials", "Your Account SID or Auth Token is incorrect"),
    );
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = await buildApp();
      const res = await inject(app, { phoneNumber: E164, accountSid: SUB_SID, authToken: "9".repeat(32) });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: "invalid_credentials", field: "authToken" });
      expect(mockPrisma.twilioAccount.upsert).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { unmockFetch(); }
  });

  it("number not in this sub → 400 not_in_account, account NOT upserted", async () => {
    mockTwilioFind([]);
    try {
      const app = await buildApp();
      const res = await inject(app, { phoneNumber: E164, accountSid: SUB_SID, authToken: SUB_TOKEN });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: "not_in_account" });
      expect(mockPrisma.twilioAccount.upsert).not.toHaveBeenCalled();
      expect(mockPrisma.phoneNumber.create).not.toHaveBeenCalled();
    } finally { unmockFetch(); }
  });

  it("duplicate number for same user → 409 duplicate, no Twilio calls", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({ id: "pn-old", userId: "u1", phoneNumber: E164, twilioSid: PN_SID });
    try {
      const app = await buildApp();
      const res = await inject(app, { phoneNumber: E164, accountSid: SUB_SID, authToken: SUB_TOKEN });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: "duplicate" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockPrisma.twilioAccount.upsert).not.toHaveBeenCalled();
    } finally { unmockFetch(); }
  });

  it("draft ClientTwilioNumber row is upgraded instead of 409", async () => {
    mockTwilioFind(REMOTE_HIT);
    mockPrisma.twilioAccount.upsert.mockResolvedValue({ id: "sub-id", userId: "u1", accountSid: SUB_SID });
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({
      id: "pn-draft", userId: "u1", phoneNumber: E164, twilioSid: null, source: "ClientTwilioNumber",
    });
    mockPrisma.phoneNumber.update.mockResolvedValue({ id: "pn-draft", phoneNumber: E164, twilioSid: PN_SID });
    try {
      const app = await buildApp();
      const res = await inject(app, {
        phoneNumber: E164, accountSid: SUB_SID, authToken: SUB_TOKEN, callerNameLookup: true,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { result: { id: string; status: string } };
      expect(body.result).toMatchObject({ id: "pn-draft", status: "ok" });
      expect(mockPrisma.phoneNumber.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: "pn-draft" },
        data: expect.objectContaining({ twilioSid: PN_SID, status: "active", callerNameLookup: true }),
      }));
      expect(mockPrisma.phoneNumber.create).not.toHaveBeenCalled();
    } finally { unmockFetch(); }
  });

  it("foreign webhook upgrades the draft row with callerNameLookup false", async () => {
    const fetchMock = mockTwilioFind([{
      sid: PN_SID, phone_number: E164, voice_url: "https://evil.example.com/voice",
      status_callback: null, voice_caller_id_lookup: false, friendly_name: "Foreign number",
    }]);
    mockPrisma.twilioAccount.upsert.mockResolvedValue({ id: "sub-id", userId: "u1", accountSid: SUB_SID });
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({
      id: "pn-draft", userId: "u1", phoneNumber: E164, twilioSid: null, source: "ClientTwilioNumber",
    });
    mockPrisma.phoneNumber.update.mockResolvedValue({ id: "pn-draft", phoneNumber: E164, twilioSid: PN_SID });
    try {
      const app = await buildApp();
      const res = await inject(app, {
        phoneNumber: E164, accountSid: SUB_SID, authToken: SUB_TOKEN, callerNameLookup: true,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { result: { id: string; status: string } };
      expect(body.result).toMatchObject({ id: "pn-draft", status: "foreign_webhook" });
      expect(mockPrisma.phoneNumber.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: "pn-draft" },
        data: expect.objectContaining({ callerNameLookup: false, status: "active" }),
      }));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally { unmockFetch(); }
  });

  it("legacy bulk body without creds → 400 use_single_add", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = await buildApp();
      for (const body of [{ phoneNumbers: E164 }, { phoneNumbers: [E164] }]) {
        const res = await inject(app, body);
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ code: "use_single_add" });
      }
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockPrisma.twilioAccount.upsert).not.toHaveBeenCalled();
    } finally { unmockFetch(); }
  });
  it("foreign webhook number → 200 foreign_webhook, no VoiceUrl update, CNAM stored false", async () => {
    const fetchMock = mockTwilioFind([{
      sid: PN_SID, phone_number: E164, voice_url: "https://evil.example.com/voice",
      status_callback: null, voice_caller_id_lookup: false, friendly_name: "Foreign number",
    }]);
    mockPrisma.twilioAccount.upsert.mockResolvedValue({
      id: "sub-id", userId: "u1", accountSid: SUB_SID,
    });
    mockPrisma.phoneNumber.create.mockResolvedValue({
      id: "pn2", phoneNumber: E164, twilioSid: PN_SID,
    });
    try {
      const app = await buildApp();
      const res = await inject(app, {
        phoneNumber: E164, accountSid: SUB_SID, authToken: SUB_TOKEN, callerNameLookup: true,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { result: { id: string; phoneNumber: string; twilioSid: string; accountSidMasked: string; status: string } };
      expect(body.result).toMatchObject({
        id: "pn2", phoneNumber: E164, twilioSid: PN_SID, accountSidMasked: MASKED, status: "foreign_webhook",
      });
      expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ twilioAccountId: "sub-id", phoneNumber: E164, callerNameLookup: false }),
      }));
      // ponytail: exactly one Twilio call (find) — VoiceUrl must NOT be overwritten on a foreign webhook.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain("/IncomingPhoneNumbers.json");
    } finally { unmockFetch(); }
  });

  it("invalid E.164 → 400 invalid_e164 with field phoneNumber, no Twilio calls", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = await buildApp();
      const res = await inject(app, { phoneNumber: "not-a-number", accountSid: SUB_SID, authToken: SUB_TOKEN });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: "invalid_e164", field: "phoneNumber" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockPrisma.twilioAccount.upsert).not.toHaveBeenCalled();
    } finally { unmockFetch(); }
  });
});

describe("GET /api/phone-numbers account mask", () => {
  it("includes accountSidMasked + last4, null account for legacy rows", async () => {
    mockPrisma.phoneNumber.findMany.mockResolvedValue([
      {
        id: "pn1", phoneNumber: E164, friendlyName: "Sub number", status: "active",
        twilioSid: PN_SID, callerNameLookup: true,
        twilioAccount: { accountSid: SUB_SID, authTokenLast4: SUB_TOKEN.slice(-4), label: "sub" },
      },
      {
        id: "pnLegacy", phoneNumber: "+15552222222", friendlyName: null, status: "active",
        twilioSid: null, callerNameLookup: false, twilioAccount: null,
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({
      method: "GET", url: "/api/phone-numbers",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { phoneNumbers: Array<{ id: string; account: { accountSidMasked: string; last4: string; label: string } | null }> };
    expect(body.phoneNumbers).toHaveLength(2);
    expect(body.phoneNumbers[0].account).toEqual({
      accountSidMasked: MASKED, last4: SUB_TOKEN.slice(-4), label: "sub",
    });
    expect(body.phoneNumbers[1].account).toBeNull();
    expect(JSON.stringify(body)).not.toContain(SUB_SID);
  });
});

describe("DELETE /api/phone-numbers/:id", () => {
  it("ClientRealNumber detaches Agent.clientNumber", async () => {
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({
      id: "pn-real", userId: "u1", phoneNumber: E164, source: "ClientRealNumber",
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "DELETE", url: "/api/phone-numbers/pn-real",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", clientNumber: E164 },
      data: { clientNumber: null },
    });
    expect(mockPrisma.phoneNumber.delete).toHaveBeenCalledWith({ where: { id: "pn-real" } });
  });
});
