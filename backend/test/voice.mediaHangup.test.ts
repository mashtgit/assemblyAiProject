import websocket from "@fastify/websocket";
import Fastify from "fastify";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { Config } from "../src/config.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";
import { createMediaStreamToken } from "../src/voice/mediaToken.js";

const { mockPrisma, createByoBridge, resolveCredsForCall, hangupTwilioCall } = vi.hoisted(() => ({
  mockPrisma: {
    agent: { findUnique: vi.fn() },
    call: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      update: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn(),
    },
    ttsConfig: { findUnique: vi.fn() },
  },
  createByoBridge: vi.fn(() => ({ start: vi.fn(async () => {}), media: vi.fn(), mark: vi.fn(), speechStarted: vi.fn(), stop: vi.fn() })),
  resolveCredsForCall: vi.fn(),
  hangupTwilioCall: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));
vi.mock("../src/voice/byoBridge.js", () => ({ createByoBridge }));
vi.mock("../src/twilio/resolveCreds.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/twilio/resolveCreds.js")>();
  return { ...orig, resolveCredsForCall };
});
vi.mock("../src/twilio/client.js", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/twilio/client.js")>();
  return { ...orig, hangupTwilioCall };
});

const apps: ReturnType<typeof Fastify>[] = [];
const sockets: WebSocket[] = [];

const CREDS = { accountSid: "ACstart", authToken: "tok-start", phoneNumberId: "pn-1" };

async function startMedia(agent: unknown) {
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
  return createByoBridge.mock.calls[0][0] as { onEnd: (reason: string) => void };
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

describe("media-stream hangup creds", () => {
  it("hangs up with creds resolved at call start when creds disappear mid-call", async () => {
    // First resolve (at authenticated start) succeeds; the account/number is
    // deleted during the call, so every later resolve returns null.
    resolveCredsForCall.mockResolvedValueOnce(CREDS).mockResolvedValue(null);
    mockPrisma.call.findUnique.mockResolvedValue({ twilioCallSid: "CA1" });

    const deps = await startMedia(agentBase);
    // Creds must be resolved at start (before any hangup), not lazily at onEnd:
    // on the old code the first resolve happens inside onEnd, so this is 0 there.
    expect(resolveCredsForCall).toHaveBeenCalledTimes(1);
    deps.onEnd("max-duration");

    await vi.waitFor(() => expect(hangupTwilioCall).toHaveBeenCalledWith(
      expect.anything(), CREDS.accountSid, CREDS.authToken, "CA1",
    ));
  });
});
