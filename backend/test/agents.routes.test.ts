import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { agentsRoutes } from "../src/routes/agents.routes.js";

const SECRET = "test-secret";
const cfg = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  assemblyAiApiKey: "test-key",
  aaiTtsHost: "tts.us.assemblyai.com",
} as unknown as Config;

const { mockPrisma, mockVerifyTts } = vi.hoisted(() => {
  const agent = {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };
  const gatewayLlmModel = { findUnique: vi.fn() };
  const externalLlmModel = { findFirst: vi.fn() };
  const ttsConfig = { findUnique: vi.fn() };
  const phoneNumber = {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  };
  return { mockPrisma: { agent, gatewayLlmModel, externalLlmModel, ttsConfig, phoneNumber }, mockVerifyTts: vi.fn() };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
vi.mock("../src/voice/tts/verify.js", () => ({ verifyTtsAccess: mockVerifyTts }));

async function buildApp(configOverride?: Partial<Config>): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(agentsRoutes, { config: { ...cfg, ...configOverride } });
  return app;
}

const apps: FastifyInstance[] = [];
const originalFetch = globalThis.fetch;
const token = signSession({ userId: "u1" }, SECRET, 3600);

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  mockVerifyTts.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  while (apps.length) await apps.pop()?.close();
});

function stubProbeOk() {
  globalThis.fetch = vi.fn()
    .mockResolvedValue(new Response(JSON.stringify({ id: "chatcmpl-1" }), { status: 200 })) as unknown as typeof fetch;
}

describe("DELETE /api/agents/:id", () => {
  it("deletes locally", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1" });
    mockPrisma.agent.delete.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "DELETE", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true });
  });
});

describe("POST /api/agents/:id/publish is local", () => {
  const agentRow = {
    id: "a1", userId: "u1", name: "op1", systemPrompt: "p",
    greeting: "g", ttsVoices: { default: "aai-alba" }, llmMode: "gateway", llmGatewayModelId: "gemini-3.6-flash",
    ttsConfig: null, languageCodes: [], keyterms: [],
    externalLlmModel: null, defaultNumberId: null, reserveNumberId: null,
    maxConcurrentCalls: 1, fallbackStrategy: "forward", callRecord: false,
    callTranscript: false, maxDurationSeconds: 180,
  };

  it("probes the LLM and activates locally without touching the Voice Agent API", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue(agentRow);
    mockPrisma.agent.update.mockImplementation(async ({ data }: never) => ({ ...agentRow, ...(data as object) }));
    stubProbeOk();

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: "active",
        publishedConfig: expect.objectContaining({
          voice: "aai-alba",
          tts: expect.objectContaining({ provider: "assemblyai", modelId: "assemblyai-tts-1", pipelineId: "default", voice: "aai-alba" }),
          llm: expect.objectContaining({ model: "gemini-3.6-flash", mode: "gateway" }),
          languageCodes: [],
          keyterms: [],
        }),
      }),
    }));
    const urls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => String(c[0]));
    expect(urls).toEqual([expect.stringContaining("/chat/completions")]);
    expect(urls.some((u) => u.includes("/v1/agents"))).toBe(false);
    expect(mockVerifyTts).toHaveBeenCalledWith(expect.objectContaining({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      voice: "aai-alba",
      language: "english",
      apiKey: "test-key",
      aaiHost: "tts.us.assemblyai.com",
    }));
  });

  it("publishes fallback config in the snapshot without any API key", async () => {
    const row = { ...agentRowForPublish(), fallbackModelIds: ["gpt-5-mini"], circuitBreaker: true };
    mockPrisma.agent.findUnique.mockResolvedValue(row);
    mockPrisma.agent.update.mockImplementation(async ({ data }: never) => ({ ...row, ...(data as object) }));
    stubProbeOk();

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    const snapshot = (mockPrisma.agent.update.mock.calls[0][0] as {
      data: { publishedConfig: Record<string, unknown> };
    }).data.publishedConfig;
    expect(snapshot.llm).toMatchObject({
      model: "gemini-3.6-flash",
      fallbackModelIds: ["gpt-5-mini"],
      circuitBreaker: true,
    });
    expect(JSON.stringify(snapshot)).not.toContain("api_key");
    expect(JSON.stringify(snapshot)).not.toContain("test-key");
  });

  it("probes only the selected pipeline for an unsupported AAI language", async () => {
    const row = {
      ...agentRowForPublish(),
      ttsConfig: { provider: "assemblyai", modelId: "assemblyai-tts-1" },
      voice: null,
      languageCodes: ["ru"],
    };
    mockPrisma.agent.findUnique.mockResolvedValue(row);
    mockPrisma.agent.update.mockImplementation(async ({ data }: never) => ({ ...row, ...(data as object) }));
    stubProbeOk();

    const app = await buildApp({ geminiPlatformApiKey: "gemini-key" } as Partial<Config>);
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    const probes = mockVerifyTts.mock.calls.map((c) => c[0] as Record<string, unknown>);
    // Selected provider only: no extra cross-provider initial route is probed.
    expect(probes).toHaveLength(1);
    expect(probes[0]).toEqual(expect.objectContaining({ provider: "assemblyai", modelId: "assemblyai-tts-1" }));
    expect(probes.some((p) => p.provider === "gemini")).toBe(false);
  });

  it("passes TtsConfig.params to verifyTtsAccess, defaulting to {}", async () => {
    const row = {
      ...agentRowForPublish(),
      ttsConfig: { provider: "assemblyai", modelId: "assemblyai-tts-1", params: { location: "us", style: "warm" } },
    };
    mockPrisma.agent.findUnique.mockResolvedValue(row);
    mockPrisma.agent.update.mockImplementation(async ({ data }: never) => ({ ...row, ...(data as object) }));
    stubProbeOk();

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(mockVerifyTts).toHaveBeenCalledWith(expect.objectContaining({ params: { location: "us", style: "warm" } }));
  });

  it("passes empty params to verifyTtsAccess when TtsConfig has none", async () => {
    const row = { ...agentRowForPublish(), ttsConfig: { provider: "assemblyai", modelId: "assemblyai-tts-1" } };
    mockPrisma.agent.findUnique.mockResolvedValue(row);
    mockPrisma.agent.update.mockImplementation(async ({ data }: never) => ({ ...row, ...(data as object) }));
    stubProbeOk();

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(mockVerifyTts).toHaveBeenCalledWith(expect.objectContaining({ params: {} }));
  });

  it("400s with the probe error when TTS is broken, without activating", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue(agentRow);
    stubProbeOk();
    const failure = 'AssemblyAI TTS probe for voice "aai-alba" (english) on tts.us.assemblyai.com failed: invalid voice id';
    mockVerifyTts.mockRejectedValueOnce(new Error(failure));

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(failure);
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("400s when the agent has no usable LLM", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({ ...agentRow, llmMode: "custom", externalLlmModel: null });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("revalidates stored language codes and keyterms before activation", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({
      ...agentRow,
      languageCodes: ["english"],
      keyterms: Array.from({ length: 101 }, (_, index) => `term-${index}`),
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("languageCodes");
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
    expect(globalThis.fetch).toBe(originalFetch);
  });

  it("rejects an invalid stored TTS registry row before activation", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({
      ...agentRow,
      voice: null,
      ttsConfig: { provider: "unknown", modelId: "not-a-model" },
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_tts_config");
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });
});

describe("direction + clientNumber validation (Stage D)", () => {
  const base = { name: "A", systemPrompt: "p", greeting: "g", voice: "alba" };

  async function post(payload: Record<string, unknown>) {
    const app = await buildApp();
    apps.push(app);
    return app.inject({ method: "POST", url: "/api/agents", headers: { cookie: `session=${token}` }, payload });
  }

  it("POST: no direction → stored as inbound with null clientNumber", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ direction: "inbound", clientNumber: null }),
    }));
  });

  it("POST: outbound accepted", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, direction: "outbound" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ direction: "outbound" }),
    }));
  });

  it("POST: invalid direction → 400, nothing created", async () => {
    const res = await post({ ...base, direction: "sideways" });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("POST: clientNumber normalized to E.164; blank → null", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, clientNumber: " +1 (414) 338-6255 " });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ clientNumber: "+14143386255" }),
    }));
    await post({ ...base, clientNumber: "" });
    expect(mockPrisma.agent.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ clientNumber: null }),
    }));
  });

  it("POST: invalid clientNumber → 400", async () => {
    const res = await post({ ...base, clientNumber: "12345" });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("PUT: direction + clientNumber flow through optional updates", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", status: "active", llmMode: "gateway", callRecord: false, callTranscript: false });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", name: "n1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` },
      payload: { direction: "outbound", clientNumber: "+14143386255" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ direction: "outbound", clientNumber: "+14143386255", status: "draft" }),
    }));
  });

  it("PUT cannot bypass Activate by setting status active", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", status: "draft", llmMode: "gateway",
      callRecord: false, callTranscript: false,
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { status: "active" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("use_activate");
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("PUT: invalid direction → 400, not saved", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", llmMode: "gateway", callRecord: false, callTranscript: false });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { direction: "nope" },
    });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });
});

describe("number sources (ClientTwilioNumber / ClientRealNumber)", () => {
  const base = { name: "A", systemPrompt: "p", greeting: "g", voice: "alba" };

  async function post(payload: Record<string, unknown>) {
    const app = await buildApp();
    apps.push(app);
    return app.inject({ method: "POST", url: "/api/agents", headers: { cookie: `session=${token}` }, payload });
  }

  it("POST: defaultNumber creates a draft ClientTwilioNumber row", async () => {
    mockPrisma.phoneNumber.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "pn-new", userId: "u1" });
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-new" });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });

    const res = await post({ ...base, defaultNumber: "+14143386255" });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ phoneNumber: "+14143386255", source: "ClientTwilioNumber", status: "pending" }),
    }));
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ defaultNumberId: "pn-new" }),
    }));
  });

  it("POST: existing number is reused without creating a row", async () => {
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({
      id: "pn1", userId: "u1", phoneNumber: "+14143386255",
      source: "ClientTwilioNumber", twilioSid: null, saasNumberId: null,
    });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });

    const res = await post({ ...base, defaultNumber: "+14143386255" });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.create).not.toHaveBeenCalled();
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ defaultNumberId: "pn1" }),
    }));
  });

  it("POST: Main creates a ClientRealNumber row for the real number", async () => {
    mockPrisma.phoneNumber.findFirst.mockResolvedValue(null);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-real" });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });

    const res = await post({ ...base, clientNumber: "+14143386255" });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ phoneNumber: "+14143386255", source: "ClientRealNumber" }),
    }));
  });

  it("POST: Main does not touch the pool number source", async () => {
    mockPrisma.phoneNumber.findFirst
      .mockResolvedValueOnce({ id: "pn_pool", userId: "u1", phoneNumber: "+15550000000", source: "callmax", twilioSid: "PNpool", saasNumberId: "sn1" })
      .mockResolvedValueOnce(null);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-real" });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });

    const res = await post({ ...base, clientNumber: "+14143386255", defaultNumber: null, defaultNumberId: "pn_pool" });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ defaultNumberId: "pn_pool" }),
    }));
  });

  it("PUT: defaultNumber marks the linked row ClientTwilioNumber", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", llmMode: "gateway",
      callRecord: false, callTranscript: false, defaultNumberId: null, clientNumber: null,
    });
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({
      id: "pn1", userId: "u1", phoneNumber: "+14143386255",
      source: "ClientTwilioNumber", twilioSid: null, saasNumberId: null,
    });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { defaultNumber: "+14143386255" },
    });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "pn1", userId: "u1" }),
      data: { source: "ClientTwilioNumber" },
    }));
  });

  it("PUT: Main creates a ClientRealNumber row for the real number", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", llmMode: "gateway",
      callRecord: false, callTranscript: false, defaultNumberId: "pn_pool", clientNumber: null,
    });
    mockPrisma.phoneNumber.findFirst.mockResolvedValue(null);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-real" });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { clientNumber: "+14143386255" },
    });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ phoneNumber: "+14143386255", source: "ClientRealNumber" }),
    }));
  });

  it("PUT: Main keeps the pool number when defaultNumber is null", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", llmMode: "gateway",
      callRecord: false, callTranscript: false, defaultNumberId: "pn_pool", clientNumber: null,
    });
    mockPrisma.phoneNumber.findFirst
      .mockResolvedValueOnce({ id: "pn_pool", userId: "u1" })
      .mockResolvedValueOnce(null);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-real" });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` },
      payload: { clientNumber: "+14143386255", defaultNumber: null, defaultNumberId: "pn_pool" },
    });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ defaultNumberId: "pn_pool" }),
    }));
  });
});

describe("TTS pipeline, voice and language validation", () => {
  const base = { name: "A", systemPrompt: "p", greeting: "g" };

  async function post(payload: Record<string, unknown>) {
    const app = await buildApp();
    apps.push(app);
    return app.inject({ method: "POST", url: "/api/agents", headers: { cookie: `session=${token}` }, payload });
  }

  it("POST: legacy bare voice is stored as canonical aai-* id in ttsVoices[pipelineId], no `voice`", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, voice: "juergen" });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.agent.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.ttsVoices).toMatchObject({ default: "aai-klausjurgen" });
    expect(data).not.toHaveProperty("voice");
  });

  it("POST: 400 when the voice does not belong to the pipeline provider", async () => {
    mockPrisma.ttsConfig.findUnique.mockResolvedValue({ id: "g1", provider: "gemini" });
    const res = await post({ ...base, ttsConfigId: "g1", voice: "aai-alba" });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("POST: languageCodes and keyterms limits are enforced", async () => {
    const codes = Array.from({ length: 11 }, (_, i) => String.fromCharCode(97 + i).repeat(2));
    let res = await post({ ...base, languageCodes: codes });
    expect(res.statusCode).toBe(400);
    res = await post({ ...base, languageCodes: ["english"] });
    expect(res.statusCode).toBe(400);
    res = await post({ ...base, keyterms: Array.from({ length: 101 }, (_, i) => `t${i}`) });
    expect(res.statusCode).toBe(400);
    res = await post({ ...base, keyterms: ["x".repeat(51)] });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("PUT: switching pipeline keeps per-pipeline voices; no legacy `voice` reset", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", ttsConfigId: null, ttsVoices: { default: "aai-alba" }, ttsConfig: { provider: "assemblyai" },
      callRecord: false, callTranscript: false,
    });
    mockPrisma.ttsConfig.findUnique.mockResolvedValue({ id: "g1", provider: "gemini" });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { ttsConfigId: "g1" },
    });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.agent.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({ ttsConfigId: "g1" });
    expect(data).not.toHaveProperty("voice");
    expect(res.json().warnings.join(" ")).not.toContain("reset to Auto");
  });

  it("aaiLanguageWarnings: pipeline 1 emits only the supported-languages notice; gemini emits none", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", ttsConfigId: null, ttsVoices: {}, ttsConfig: { provider: "assemblyai" },
      callRecord: false, callTranscript: false,
    });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    // pipeline 1 (assemblyai), languageCodes with unsupported ru — no per-language extras
    const aai = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { languageCodes: ["ru"] },
    });
    expect(aai.json().warnings).toEqual(["AssemblyAI TTS-1 speaks en, es, de, fr, it, pt only."]);

    // pipeline 2 (gemini): none
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", ttsConfigId: "tts_platform_gemini", ttsVoices: {}, ttsConfig: { provider: "gemini" },
      callRecord: false, callTranscript: false,
    });
    const gem = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { languageCodes: ["ru"] },
    });
    expect(gem.json().warnings).toEqual([]);
  });

  it("PUT: 400 when an explicit voice is invalid for the new pipeline", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", voice: null, ttsConfig: { provider: "assemblyai" },
      callRecord: false, callTranscript: false,
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { voice: "Kore" },
    });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });
});

describe("publish requires a runtime that can actually answer", () => {
  it("activates a byo agent without any remote id", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({
      id: "a1", userId: "u1", name: "n", systemPrompt: "p", greeting: "g",
      voice: "aai-alba", llmMode: "gateway",
      llmGatewayModelId: "gemini-3.6-flash", externalLlmModelId: null, ttsConfig: null,
      languageCodes: [], keyterms: [], defaultNumber: null, reserveNumber: null,
      maxConcurrentCalls: 1, fallbackStrategy: "forward", callRecord: false,
      callTranscript: false, maxDurationSeconds: 180,
    });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", status: "active" });
    stubProbeOk();
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "active" }),
    }));
  });

});

describe("Gateway fallback models", () => {
  const base = {
    name: "A", systemPrompt: "p", greeting: "g", voice: "alba",
    llmMode: "gateway", llmGatewayModelId: "gemini-3.6-flash",
  };

  async function post(payload: Record<string, unknown>) {
    const app = await buildApp();
    apps.push(app);
    return app.inject({ method: "POST", url: "/api/agents", headers: { cookie: `session=${token}` }, payload });
  }

  it("rejects a fallback outside the gateway whitelist", async () => {
    const res = await post({ ...base, fallbackModelIds: ["not-a-model"] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("fallback");
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("rejects a fallback equal to the primary model", async () => {
    const res = await post({ ...base, fallbackModelIds: ["gemini-3.6-flash"] });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("primary");
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("rejects more than two fallbacks", async () => {
    const res = await post({ ...base, fallbackModelIds: ["gpt-5-mini", "gpt-5.2", "claude-sonnet-4-6"] });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("persists valid fallbacks and circuitBreaker on create", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, fallbackModelIds: ["gpt-5-mini", "claude-sonnet-4-6"], circuitBreaker: true });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        fallbackModelIds: ["gpt-5-mini", "claude-sonnet-4-6"],
        circuitBreaker: true,
      }),
    }));
  });

  it("never stores fallbacks for a custom provider", async () => {
    mockPrisma.externalLlmModel.findFirst.mockResolvedValue({ id: "m1", userId: "u1" });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({
      name: "A", systemPrompt: "p", greeting: "g",
      llmMode: "custom", externalLlmModelId: "m1",
      fallbackModelIds: ["gpt-5-mini"], circuitBreaker: true,
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ fallbackModelIds: [], circuitBreaker: false }),
    }));
  });

  it("PUT persists fallbacks and clears them when switching to custom", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", status: "draft", llmMode: "gateway", llmGatewayModelId: "gemini-3.6-flash",
      circuitBreaker: false, fallbackModelIds: [], voice: null, ttsConfig: null,
      callRecord: false, callTranscript: false,
    });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });
    const app = await buildApp();
    apps.push(app);

    let res = await app.inject({
      method: "PUT", url: "/api/agents/a1", headers: { cookie: `session=${token}` },
      payload: { fallbackModelIds: ["gpt-5-mini"], circuitBreaker: true },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ fallbackModelIds: ["gpt-5-mini"], circuitBreaker: true }),
    }));

    mockPrisma.externalLlmModel.findFirst.mockResolvedValue({ id: "m1", userId: "u1" });
    res = await app.inject({
      method: "PUT", url: "/api/agents/a1", headers: { cookie: `session=${token}` },
      payload: { llmMode: "custom", externalLlmModelId: "m1" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ fallbackModelIds: [], circuitBreaker: false }),
    }));
  });

  it("POST forces circuitBreaker false when no fallback survives validation", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, circuitBreaker: true });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ fallbackModelIds: [], circuitBreaker: false }),
    }));
  });

  it("PUT forces circuitBreaker false when no fallbacks are configured", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", status: "draft", llmMode: "gateway", llmGatewayModelId: "gemini-3.6-flash",
      fallbackModelIds: [], circuitBreaker: true, voice: null, ttsConfig: null,
      callRecord: false, callTranscript: false,
    });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1", headers: { cookie: `session=${token}` }, payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ circuitBreaker: false }),
    }));
  });

  it("PUT with an empty primary validates fallbacks against the default model", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", status: "draft", llmMode: "gateway", llmGatewayModelId: "gpt-5.2",
      fallbackModelIds: [], circuitBreaker: false, voice: null, ttsConfig: null,
      callRecord: false, callTranscript: false,
    });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1", headers: { cookie: `session=${token}` },
      payload: { llmGatewayModelId: "", fallbackModelIds: ["gemini-3.6-flash"] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("primary");
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });

  it("publish probes the primary model plus every fallback", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({
      ...agentRowForPublish(),
      fallbackModelIds: ["gpt-5-mini", "claude-sonnet-4-6"],
      circuitBreaker: true,
    });
    mockPrisma.agent.update.mockImplementation(async ({ data }: never) => ({ ...agentRowForPublish(), ...(data as object) }));
    stubProbeOk();

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish", headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const models = calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)).model);
    expect(models).toEqual(["gemini-3.6-flash", "gpt-5-mini", "claude-sonnet-4-6"]);
  });
});

function agentRowForPublish() {
  return {
    id: "a1", userId: "u1", name: "op1", systemPrompt: "p", greeting: "g", voice: "aai-alba",
    llmMode: "gateway", llmGatewayModelId: "gemini-3.6-flash",
    ttsConfig: null, languageCodes: [], keyterms: [],
    externalLlmModel: null, defaultNumber: null, reserveNumber: null,
    maxConcurrentCalls: 1, fallbackStrategy: "forward", callRecord: false,
    callTranscript: false, maxDurationSeconds: 180,
    fallbackModelIds: [] as string[], circuitBreaker: false,
  };
}



describe("Task 8: per-pipeline ttsVoices + per-pipeline wiring", () => {
  const base = { name: "A", systemPrompt: "p", greeting: "g" };

  async function post(payload: Record<string, unknown>) {
    const app = await buildApp();
    apps.push(app);
    return app.inject({ method: "POST", url: "/api/agents", headers: { cookie: `session=${token}` }, payload });
  }

  it("POST: `voice` writes only into ttsVoices[pipelineId]; no `voice` field", async () => {
    mockPrisma.ttsConfig.findUnique.mockResolvedValue({ id: "g1", provider: "gemini", modelId: "gemini-3.8-flash-tts" });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, ttsConfigId: "g1", voice: "Kore" });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.agent.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({ ttsConfigId: "g1", ttsVoices: { g1: "Kore" } });
    expect(data).not.toHaveProperty("voice");
  });

  it("POST: default pipeline keyed `default`", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, voice: "aai-eve" });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.agent.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.ttsVoices).toMatchObject({ default: "aai-eve" });
    expect(data).not.toHaveProperty("voice");
  });

  it("POST: reads an incoming ttsVoices map; per-pipeline `voice` wins for its pipeline", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({
      ...base,
      voice: "aai-eve",
      ttsVoices: { default: "aai-mary" },
    });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.agent.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.ttsVoices).toMatchObject({ default: "aai-eve" }); // per-pipeline `voice` wins
  });

  it("POST: 400 when a ttsVoices entry is invalid for its pipeline", async () => {
    const res = await post({ ...base, ttsVoices: { default: "Kore" } }); // Gemini voice, AAI pipeline
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("PUT: per-pipeline `voice` writes into ttsVoices[pipelineId]; switching pipeline keeps both voices", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", voice: "aai-alba", ttsConfigId: null, ttsVoices: { default: "aai-alba" },
      ttsConfig: null, callRecord: false, callTranscript: false,
    });
    mockPrisma.ttsConfig.findUnique.mockResolvedValue({ id: "g1", provider: "gemini", modelId: "gemini-3.8-flash-tts" });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { ttsConfigId: "g1", voice: "Kore" },
    });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.agent.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({
      ttsConfigId: "g1",
      // default pipeline voice kept; gemini pipeline gets its own key
      ttsVoices: { default: "aai-alba", g1: "Kore" },
    });
    expect(data).not.toHaveProperty("voice");
  });

  it("PUT: reads + writes ttsVoices map", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", voice: null, ttsConfigId: null, ttsVoices: {},
      ttsConfig: null, callRecord: false, callTranscript: false,
    });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { ttsVoices: { default: "aai-eve" } },
    });
    expect(res.statusCode).toBe(200);
    const data = mockPrisma.agent.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.ttsVoices).toMatchObject({ default: "aai-eve" });
    expect(data).not.toHaveProperty("voice");
  });

  it("PUT: 400 when a ttsVoices entry is invalid for its pipeline", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", voice: null, ttsConfigId: null, ttsVoices: {},
      ttsConfig: null, callRecord: false, callTranscript: false,
    });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { ttsVoices: { default: "not-a-voice" } },
    });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });
});

describe("Task 8: publish per-pipeline + fallback", () => {
  function publishRow(over: Record<string, unknown> = {}) {
    return {
      id: "a1", userId: "u1", name: "n", systemPrompt: "p", greeting: "g",
      voice: null, ttsVoices: {}, ttsConfigId: null,
      llmMode: "gateway", llmGatewayModelId: "gemini-3.6-flash", externalLlmModelId: null,
      fallbackModelIds: [], circuitBreaker: false, ttsConfig: null,
      languageCodes: [], keyterms: [], defaultNumber: null, reserveNumber: null,
      maxConcurrentCalls: 1, fallbackStrategy: "forward", callRecord: false,
      callTranscript: false, maxDurationSeconds: 180, ...over,
    };
  }

  async function publish() {
    const app = await buildApp();
    apps.push(app);
    return app.inject({ method: "POST", url: "/api/agents/a1/publish", headers: { cookie: `session=${token}` } });
  }

  it("snapshot includes pipeline id + voice + params + allowCrossProviderFallback", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue(publishRow({
      ttsConfigId: "g1", voice: null, ttsVoices: { g1: "Kore" },
      ttsConfig: { id: "g1", provider: "gemini", modelId: "gemini-3.8-flash-tts", params: { location: "us" }, allowCrossProviderFallback: false, fallbackPipelineId: null },
    }));
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", status: "active" });
    stubProbeOk();
    const app = await buildApp({ geminiPlatformApiKey: "gemini-key" } as Partial<Config>);
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/agents/a1/publish", headers: { cookie: `session=${token}` } });
    expect(res.statusCode).toBe(200);
    const snapshot = (mockPrisma.agent.update.mock.calls[0][0] as { data: { publishedConfig: Record<string, unknown> } }).data.publishedConfig;
    expect(snapshot.ttsVoices).toMatchObject({ g1: "Kore" });
    expect(snapshot.tts).toMatchObject({
      provider: "gemini", pipelineId: "g1", voice: "Kore", params: { location: "us" }, allowCrossProviderFallback: false, fallbackPipelineId: null,
    });
    expect(snapshot.voice).toBe("Kore");
    // probes selected only
    expect(mockVerifyTts).toHaveBeenCalledTimes(1);
    expect(mockVerifyTts).toHaveBeenCalledWith(expect.objectContaining({ provider: "gemini", voice: "Kore", params: { location: "us" } }));
  });

  it("uses per-pipeline voice `ttsVoices[pipelineId] ?? null`", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue(publishRow({ ttsVoices: { default: "aai-eve" } }));
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", status: "active" });
    stubProbeOk();
    const res = await publish();
    expect(res.statusCode).toBe(200);
    const snapshot = (mockPrisma.agent.update.mock.calls[0][0] as { data: { publishedConfig: Record<string, unknown> } }).data.publishedConfig;
    expect(snapshot.voice).toBe("aai-eve"); // resolved from ttsVoices[pipelineId]
    expect(mockVerifyTts).toHaveBeenCalledWith(expect.objectContaining({ voice: "aai-eve" }));
  });

  it("`fallbackPipelineId` resolved -> fallback pipeline only when allowCrossProviderFallback", async () => {
    const cfg = { id: "t1", provider: "assemblyai", modelId: "assemblyai-tts-1", params: null, allowCrossProviderFallback: true, fallbackPipelineId: "f1" };
    mockPrisma.agent.findUnique.mockResolvedValue(publishRow({ ttsConfigId: "t1", ttsConfig: cfg }));
    mockPrisma.ttsConfig.findUnique.mockResolvedValue({ id: "f1", provider: "gemini", modelId: "gemini-3.8-flash-tts", params: null });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", status: "active" });
    stubProbeOk();
    const app = await buildApp({ geminiPlatformApiKey: "gemini-key" } as Partial<Config>);
    apps.push(app);
    const res = await app.inject({ method: "POST", url: "/api/agents/a1/publish", headers: { cookie: `session=${token}` } });
    expect(res.statusCode).toBe(200);
    const snapshot = (mockPrisma.agent.update.mock.calls[0][0] as { data: { publishedConfig: Record<string, unknown> } }).data.publishedConfig;
    expect(snapshot.tts).toMatchObject({ allowCrossProviderFallback: true, fallbackPipelineId: "f1" });
    expect(mockPrisma.ttsConfig.findUnique).toHaveBeenCalledWith({ where: { id: "f1" } });
    expect(mockVerifyTts).toHaveBeenCalledTimes(1); // probes selected only
  });

  it("fallbackPipelineId NOT resolved when allowCrossProviderFallback=false", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue(publishRow({
      ttsConfigId: "t1",
      ttsConfig: { id: "t1", provider: "assemblyai", modelId: "assemblyai-tts-1", params: null, allowCrossProviderFallback: false, fallbackPipelineId: "f1" },
    }));
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", status: "active" });
    stubProbeOk();
    const res = await publish();
    expect(res.statusCode).toBe(200);
    const snapshot = (mockPrisma.agent.update.mock.calls[0][0] as { data: { publishedConfig: Record<string, unknown> } }).data.publishedConfig;
    expect(snapshot.tts).toMatchObject({ allowCrossProviderFallback: false, fallbackPipelineId: null });
    expect(mockPrisma.ttsConfig.findUnique).not.toHaveBeenCalledWith({ where: { id: "f1" } });
  });
});