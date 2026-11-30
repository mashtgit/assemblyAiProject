import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { ttsConfigsRoutes } from "../src/routes/ttsConfigs.routes.js";
import { normalizeVoice, defaultVoice, isAaiTtsLanguage } from "../src/voice/catalog.js";

const SECRET = "test-secret";
const cfg = { sessionSecret: SECRET } as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: { ttsConfig: { findMany: vi.fn() } },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

const apps: FastifyInstance[] = [];
async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(ttsConfigsRoutes, { config: cfg });
  apps.push(app);
  return app;
}
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

const token = signSession({ userId: "u1" }, SECRET, 3600);

describe("GET /api/tts-configs", () => {
  it("returns the platform registry for any authenticated user", async () => {
    mockPrisma.ttsConfig.findMany.mockResolvedValue([
      {
        id: "tts_default_aai", type: "default", name: "AssemblyAI TTS-1", provider: "assemblyai", modelId: "assemblyai-tts-1",
        params: {}, allowCrossProviderFallback: false, fallbackPipelineId: null,
      },
      {
        id: "tts_platform_gemini", type: "custom", name: "Gemini TTS (CallMax)", provider: "gemini", modelId: "gemini-3.8-flash-tts",
        params: { location: "global" }, allowCrossProviderFallback: false, fallbackPipelineId: null,
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/tts-configs", headers: { cookie: `session=${token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().configs).toHaveLength(2);
    expect(res.json().configs[1]).toMatchObject({ provider: "gemini", modelId: "gemini-3.8-flash-tts" });
    expect(res.json().configs[0]).toMatchObject({ params: {}, allowCrossProviderFallback: false, fallbackPipelineId: null });
    expect(res.json().configs[1].params).toEqual({ location: "global" });
  });

  it("401s without a session", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/tts-configs" });
    expect(res.statusCode).toBe(401);
  });
});

describe("GET /api/tts-configs/voices", () => {
  it("lists voices per provider and the AAI language set", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/tts-configs/voices", headers: { cookie: `session=${token}` } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.voices.assemblyai.some((v: { id: string }) => v.id === "aai-alba")).toBe(true);
    expect(body.voices.gemini.some((v: { id: string }) => v.id === "Kore")).toBe(true);
    expect(body.aaiLanguages).toEqual(["en", "es", "de", "fr", "it", "pt"]);
  });
});

describe("voice catalog", () => {
  it("normalizes legacy bare AAI names and the juergen alias", () => {
    expect(normalizeVoice("assemblyai", "alba")).toBe("aai-alba");
    expect(normalizeVoice("assemblyai", "aai-alba")).toBe("aai-alba");
    expect(normalizeVoice("assemblyai", "juergen")).toBe("aai-klausjurgen");
    expect(normalizeVoice("assemblyai", "Kore")).toBeNull();
  });

  it("keeps Gemini voices exact and rejects AAI ids", () => {
    expect(normalizeVoice("gemini", "Kore")).toBe("Kore");
    expect(normalizeVoice("gemini", "aai-alba")).toBeNull();
  });

  it("picks language-native AAI defaults and knows the supported set", () => {
    expect(defaultVoice("assemblyai", "it")).toBe("aai-giada");
    expect(defaultVoice("assemblyai", "ru")).toBe("aai-alba");
    expect(defaultVoice("gemini", "en")).toBe("Kore");
    expect(isAaiTtsLanguage("ru")).toBe(false);
    expect(isAaiTtsLanguage("pt")).toBe(true);
  });
});
