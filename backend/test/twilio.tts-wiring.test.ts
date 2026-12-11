import websocket from "@fastify/websocket";
import Fastify from "fastify";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { Config } from "../src/config.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";
import { createMediaStreamToken } from "../src/voice/mediaToken.js";

const { mockPrisma, createByoBridge } = vi.hoisted(() => ({
  mockPrisma: {
    agent: { findUnique: vi.fn() },
    call: { updateMany: vi.fn().mockResolvedValue({ count: 0 }), update: vi.fn().mockResolvedValue({}), findUnique: vi.fn() },
    ttsConfig: { findUnique: vi.fn() },
  },
  createByoBridge: vi.fn(() => ({ start: vi.fn(async () => {}), media: vi.fn(), mark: vi.fn(), speechStarted: vi.fn(), stop: vi.fn() })),
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
vi.mock("../src/voice/byoBridge.js", () => ({ createByoBridge }));

const apps: ReturnType<typeof Fastify>[] = [];
const sockets: WebSocket[] = [];

async function startMedia(agent: unknown, configExtra: Partial<Config> = {}) {
  mockPrisma.agent.findUnique.mockResolvedValue(agent);
  const app = Fastify();
  await app.register(websocket);
  await app.register(twilioMediaRoutes, {
    config: {
      publicBaseUrl: "https://voice.example.com",
      nodeEnv: "test",
      sessionSecret: "test-session-secret",
      assemblyAiApiKey: "aai-key",
      geminiPlatformApiKey: "gem-key",
      aaiTtsHost: "tts.us.assemblyai.com",
      aaiStreamingHost: "streaming.us.assemblyai.com",
      aaiSttMode: "balanced",
      aaiVoiceFocus: true,
      ...configExtra,
    } as Config,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  apps.push(app);
  const { port } = app.server.address() as AddressInfo;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/media-stream`);
  await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
  sockets.push(socket);
  socket.send(JSON.stringify({
    event: "start",
    start: {
      streamSid: "MZ1",
      callSid: "CA1",
      customParameters: { callId: "call-1", agentId: "agent-1", token: createMediaStreamToken("call-1", "agent-1", "test-session-secret") },
    },
  }));
  await vi.waitFor(() => expect(createByoBridge).toHaveBeenCalled());
}

afterEach(async () => {
  await Promise.all(sockets.splice(0).map((s) => new Promise<void>((r) => { if (s.readyState === WebSocket.CLOSED) return r(); s.once("close", () => r()); s.close(); setTimeout(r, 500); })));
  while (apps.length) await apps.pop()?.close();
  vi.clearAllMocks();
});

const agentBase = {
  id: "agent-1", userId: "u1", status: "active", businessId: null, name: "n", systemPrompt: "p", greeting: "g",
  ttsVoices: {}, ttsConfigId: null, languageCodes: [], keyterms: [],
  maxDurationSeconds: 180, llmMode: "gateway", llmGatewayModelId: "gemini-3.6-flash",
  externalLlmModelId: null, fallbackModelIds: [], circuitBreaker: false, externalLlmModel: null, ttsConfig: null,
};

describe("twilioMedia TTS pipeline wiring", () => {
  it("passes provider/modelId/params/pipelineId/fallback + keys for the default pipeline; no `voice`", async () => {
    await startMedia({ ...agentBase, ttsVoices: { default: "aai-eve" } });
    const deps = createByoBridge.mock.calls[0][0] as Record<string, unknown>;
    expect(deps).toMatchObject({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      params: {},
      pipelineId: "default",
      allowCrossProviderFallback: false,
      fallbackPipelineId: null,
      fallbackPipeline: null,
    });
    expect(deps).not.toHaveProperty("voice");
    // keys
    expect(deps.config).toMatchObject({
      assemblyAiApiKey: "aai-key",
      geminiPlatformApiKey: "gem-key",
      aaiTtsHost: "tts.us.assemblyai.com",
    });
    // byoBridge reads ttsVoices[pipelineId]; no legacy `voice`
    expect(deps.agent).toMatchObject({ ttsVoices: { default: "aai-eve" }, ttsConfigId: null });
    expect((deps.agent as Record<string, unknown>).voice).toBeUndefined();
  });

  it("uses selected ttsConfig: provider/modelId/params + per-pipeline voice + pipelineId", async () => {
    await startMedia({
      ...agentBase,
      ttsConfigId: "t1",
      ttsVoices: { t1: "Puck" },
      ttsConfig: { id: "t1", provider: "gemini", modelId: "gemini-3.8-flash-tts", params: { location: "us" }, allowCrossProviderFallback: false, fallbackPipelineId: null },
    });
    const deps = createByoBridge.mock.calls[0][0] as Record<string, unknown>;
    expect(deps).toMatchObject({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      params: { location: "us" }, // TtsConfig.params
      pipelineId: "t1",
    });
    expect(deps).not.toHaveProperty("voice");
    expect((deps.agent as { ttsVoices: Record<string, string> }).ttsVoices).toEqual({ t1: "Puck" });
  });

  it("resolves `fallbackPipelineId` -> fallback pipeline only when allowCrossProviderFallback", async () => {
    mockPrisma.ttsConfig.findUnique.mockResolvedValue({ id: "f1", provider: "gemini", modelId: "gemini-3.8-flash-tts", params: { location: "eu" } });
    await startMedia({
      ...agentBase,
      ttsConfigId: "t1",
      ttsConfig: { id: "t1", provider: "assemblyai", modelId: "assemblyai-tts-1", params: null, allowCrossProviderFallback: true, fallbackPipelineId: "f1" },
    });
    const deps = createByoBridge.mock.calls[0][0] as Record<string, unknown>;
    expect(deps).toMatchObject({
      allowCrossProviderFallback: true,
      fallbackPipelineId: "f1",
      fallbackPipeline: { provider: "gemini", modelId: "gemini-3.8-flash-tts", params: { location: "eu" }, pipelineId: "f1" },
    });
    expect(mockPrisma.ttsConfig.findUnique).toHaveBeenCalledWith({ where: { id: "f1" } });
  });

  it("fallbackPipelineId NOT resolved when allowCrossProviderFallback=false", async () => {
    await startMedia({
      ...agentBase,
      ttsConfigId: "t1",
      ttsConfig: { id: "t1", provider: "assemblyai", modelId: "assemblyai-tts-1", params: null, allowCrossProviderFallback: false, fallbackPipelineId: "f1" },
    });
    const deps = createByoBridge.mock.calls[0][0] as Record<string, unknown>;
    expect(deps).toMatchObject({ allowCrossProviderFallback: false, fallbackPipelineId: null, fallbackPipeline: null });
    expect(mockPrisma.ttsConfig.findUnique).not.toHaveBeenCalledWith({ where: { id: "f1" } });
  });
});
