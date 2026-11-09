import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { agentsRoutes } from "../src/routes/agents.routes.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";
import {
  ensureRecordingConfig,
  ensureTranscriptionConfig,
} from "../src/twilio/voiceConfigs.js";
import { encrypt } from "../src/utils/crypto.js";

const SECRET = "test-secret";
const cfg = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
  nodeEnv: "test",
  assemblyAiApiKey: "test-key",
  aaiEndpointHost: "agents.assemblyai.com",
} as unknown as Config;

const MASTER_SID = "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SUB_SID = "ACbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const MASTER_TOKEN = "m".repeat(32);
const SUB_TOKEN = "s".repeat(32);

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    agent: {
      findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(),
      create: vi.fn(), update: vi.fn(), delete: vi.fn(),
    },
    phoneNumber: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    twilioAccount: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    call: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
    gatewayLlmModel: { findUnique: vi.fn() },
    externalLlmModel: { findFirst: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
vi.mock("../src/twilio/voiceConfigs.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/twilio/voiceConfigs.js")>();
  return { ...orig, ensureRecordingConfig: vi.fn(), ensureTranscriptionConfig: vi.fn() };
});

const token = signSession({ userId: "u1" }, SECRET, 3600);
const apps: FastifyInstance[] = [];

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(formbody);
  await app.register(websocket);
  await app.register(agentsRoutes, { config: cfg });
  await app.register(twilioMediaRoutes, { config: cfg });
  return app;
}

const subPn = { id: "pn1", userId: "u1", phoneNumber: "+15550002222", twilioAccountId: "accSub", callerNameLookup: false };
const subAcc = {
  id: "accSub", userId: "u1", accountSid: SUB_SID,
  authTokenEnc: encrypt(SUB_TOKEN, SECRET),
  recordingConfigId: "RC-sub", transcriptionConfigId: "TRX-sub",
};

beforeEach(() => {
  vi.resetAllMocks();
  process.env.TWILIO_SKIP_SIGNATURE = "1";
  mockPrisma.phoneNumber.findFirst.mockResolvedValue(subPn);
  mockPrisma.phoneNumber.findUnique.mockResolvedValue(subPn);
  mockPrisma.twilioAccount.findUnique.mockResolvedValue(subAcc);
  mockPrisma.twilioAccount.findFirst.mockResolvedValue({
    id: "accMaster", userId: "u1", accountSid: MASTER_SID, authTokenEnc: encrypt(MASTER_TOKEN, SECRET),
  });
  vi.mocked(ensureRecordingConfig).mockResolvedValue({ id: "RC-sub", created: true });
  vi.mocked(ensureTranscriptionConfig).mockResolvedValue({ id: "TRX-sub", created: true });
});
afterEach(async () => {
  delete process.env.TWILIO_SKIP_SIGNATURE;
  while (apps.length) await apps.pop()?.close();
});

function agentPayload(extra: Record<string, unknown> = {}) {
  return {
    name: "a1", systemPrompt: "sys", greeting: "hi", voice: "alba",
    ...extra,
  };
}

describe("POST /api/agents provisions voice configs on the number's sub account", () => {
  it("agent create with record provisions config on number's sub account, not master's", async () => {
    mockPrisma.agent.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "a1", ...data }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents",
      headers: { cookie: `session=${token}`, "content-type": "application/json" },
      payload: agentPayload({ callRecord: true, defaultNumberId: "pn1" }),
    });
    expect(res.statusCode).toBe(200);
    expect(vi.mocked(ensureRecordingConfig).mock.calls[0][0]).toBe(SUB_SID);
    expect(vi.mocked(ensureRecordingConfig).mock.calls[0][1]).toBe(SUB_TOKEN);
    expect(mockPrisma.twilioAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "accSub" }, data: expect.objectContaining({ recordingConfigId: "RC-sub" }) }),
    );
    expect(mockPrisma.agent.create.mock.calls[0][0].data).toMatchObject({ recordingConfigId: "RC-sub" });
  });

  it("agent create record without defaultNumber → 409 default_number_required", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents",
      headers: { cookie: `session=${token}`, "content-type": "application/json" },
      payload: agentPayload({ callRecord: true }),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("default_number_required");
    expect(ensureRecordingConfig).not.toHaveBeenCalled();
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("PUT enabling record without any defaultNumber → 409 default_number_required", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", llmMode: "managed", callRecord: false, callTranscript: false, defaultNumberId: null,
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}`, "content-type": "application/json" },
      payload: { callRecord: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("default_number_required");
  });

  it("PUT {defaultNumberId: subB} with existing callRecord true re-provisions on B", async () => {
    const SUBB_SID = "ACcccccccccccccccccccccccccccccccc";
    const SUBB_TOKEN = "b".repeat(32);
    const pnB = { id: "pnB", userId: "u1", phoneNumber: "+15550003333", twilioAccountId: "accB", callerNameLookup: false };
    const accB = { id: "accB", userId: "u1", accountSid: SUBB_SID, authTokenEnc: encrypt(SUBB_TOKEN, SECRET) };
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", assemblyAgentId: null, llmMode: "managed",
      callRecord: true, callTranscript: false, defaultNumberId: "pn1",
    });
    mockPrisma.phoneNumber.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "pnB" ? pnB : subPn,
    );
    mockPrisma.phoneNumber.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "pnB" ? pnB : subPn,
    );
    mockPrisma.twilioAccount.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "accB" ? accB : subAcc,
    );
    mockPrisma.agent.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "a1", ...data }));
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}`, "content-type": "application/json" },
      payload: { defaultNumberId: "pnB" },
    });
    expect(res.statusCode).toBe(200);
    expect(vi.mocked(ensureRecordingConfig).mock.calls[0][0]).toBe(SUBB_SID);
    expect(vi.mocked(ensureRecordingConfig).mock.calls[0][1]).toBe(SUBB_TOKEN);
    expect(mockPrisma.twilioAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "accB" } }),
    );
  });
});

describe("call-time config selection prefers the number's account", () => {
  it("call recording uses pn account configId (legacy agent field ignored when account has one)", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", userId: "u1", assemblyAgentId: "aa1", status: "active",
      callRecord: true, recordingConfigId: "RC-legacy",
      callTranscript: false, transcriptionConfigId: null,
      maxConcurrentCalls: 5, fallbackStrategy: "forward",
    });
    mockPrisma.call.count.mockResolvedValue(0);
    mockPrisma.call.findFirst.mockResolvedValue(null);
    mockPrisma.call.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "c1", ...data }));
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ sid: "RE123" }), { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = await buildApp();
      apps.push(app);
      const res = await app.inject({
        method: "POST", url: "/twilio/voice",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "CallSid=CA123&From=%2B15550001111&To=%2B15550002222",
      });
      expect(res.statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, { body: URLSearchParams }];
      expect(String(url)).toContain(SUB_SID);
      expect(String(init.body)).toContain("RC-sub");
      expect(String(init.body)).not.toContain("RC-legacy");
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });

  it("recording callback uses pn account transcriptionConfigId", async () => {
    const call = { id: "c1", userId: "u1", phoneNumberId: "pn1", agentId: "a1", twilioCallSid: "CA123", from: "+15550001111", to: "+15550002222" };
    mockPrisma.call.findFirst.mockResolvedValue(call);
    mockPrisma.call.findUnique.mockResolvedValue(call);
    mockPrisma.call.update.mockResolvedValue(call);
    mockPrisma.agent.findUnique.mockResolvedValue({
      id: "a1", callRecord: true, recordingConfigId: "RC-legacy",
      callTranscript: true, transcriptionConfigId: "TRX-legacy",
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ transcription: { id: "TRX-id" } }), { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = await buildApp();
      apps.push(app);
      const res = await app.inject({
        method: "POST", url: "/twilio/recording-callback",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "CallSid=CA123&RecordingSid=RE123&RecordingStatus=completed",
      });
      expect(res.statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
      expect(String(url)).toContain("Transcriptions");
      expect(String(init.body)).toContain("TRX-sub");
      expect(String(init.body)).not.toContain("TRX-legacy");
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });

  it("voice: account config null + legacy present → falls back to legacy recording config", async () => {
    mockPrisma.twilioAccount.findUnique.mockResolvedValue({ ...subAcc, recordingConfigId: null });
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", userId: "u1", assemblyAgentId: "aa1", status: "active",
      callRecord: true, recordingConfigId: "RC-legacy",
      callTranscript: false, transcriptionConfigId: null,
      maxConcurrentCalls: 5, fallbackStrategy: "forward",
    });
    mockPrisma.call.count.mockResolvedValue(0);
    mockPrisma.call.findFirst.mockResolvedValue(null);
    mockPrisma.call.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "c1", ...data }));
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ sid: "RE123" }), { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = await buildApp();
      apps.push(app);
      const res = await app.inject({
        method: "POST", url: "/twilio/voice",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "CallSid=CA123&From=%2B15550001111&To=%2B15550002222",
      });
      expect(res.statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, { body: URLSearchParams }];
      expect(String(url)).toContain(SUB_SID);
      expect(String(init.body)).toContain("RC-legacy");
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });

  it("recording-callback: account config null + legacy present → falls back to legacy transcription config", async () => {
    const call = { id: "c1", userId: "u1", phoneNumberId: "pn1", agentId: "a1", twilioCallSid: "CA123", from: "+15550001111", to: "+15550002222" };
    mockPrisma.twilioAccount.findUnique.mockResolvedValue({ ...subAcc, transcriptionConfigId: null });
    mockPrisma.call.findFirst.mockResolvedValue(call);
    mockPrisma.call.findUnique.mockResolvedValue(call);
    mockPrisma.call.update.mockResolvedValue(call);
    mockPrisma.agent.findUnique.mockResolvedValue({
      id: "a1", callRecord: true, recordingConfigId: "RC-sub",
      callTranscript: true, transcriptionConfigId: "TRX-legacy",
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ transcription: { id: "TRX-id" } }), { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = await buildApp();
      apps.push(app);
      const res = await app.inject({
        method: "POST", url: "/twilio/recording-callback",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "CallSid=CA123&RecordingSid=RE123&RecordingStatus=completed",
      });
      expect(res.statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
      expect(String(url)).toContain("Transcriptions");
      expect(String(init.body)).toContain("TRX-legacy");
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });
});
