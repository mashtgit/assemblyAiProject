import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { AAI_TTS_LANGUAGES, TTS_MODELS, getVoices, type TtsProvider } from "../voice/catalog.js";

const ALL_PROVIDERS: TtsProvider[] = ["assemblyai", "gemini", "grok", "cartesia"];

// Platform TTS registry is seed-only (migration): tenants can read and pick a
// row; there is no write API and no tenant key storage.
export const ttsConfigsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  app.get("/api/tts-configs", { preHandler: authGuard({ secret: config.sessionSecret }) }, async () => {
    const configs = await prisma.ttsConfig.findMany({ orderBy: { createdAt: "asc" } });
    return { configs };
  });

  app.get("/api/tts-configs/voices", { preHandler: authGuard({ secret: config.sessionSecret }) }, async () => ({
    // all providers incl. stubs (grok/cartesia empty); models has empty arrays for stubs
    voices: Object.fromEntries(ALL_PROVIDERS.map((p) => [p, getVoices(p)])),
    models: TTS_MODELS,
    aaiLanguages: AAI_TTS_LANGUAGES,
  }));
};
