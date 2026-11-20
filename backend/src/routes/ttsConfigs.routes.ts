import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { AAI_TTS_LANGUAGES, GEMINI_VOICES, AAI_VOICES, TTS_MODELS } from "../voice/catalog.js";

// Platform TTS registry is seed-only (migration): tenants can read and pick a
// row; there is no write API and no tenant key storage.
export const ttsConfigsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  app.get("/api/tts-configs", { preHandler: authGuard({ secret: config.sessionSecret }) }, async () => {
    const configs = await prisma.ttsConfig.findMany({ orderBy: { createdAt: "asc" } });
    return { configs };
  });

  app.get("/api/tts-configs/voices", { preHandler: authGuard({ secret: config.sessionSecret }) }, async () => ({
    voices: { assemblyai: AAI_VOICES, gemini: GEMINI_VOICES },
    models: TTS_MODELS,
    aaiLanguages: AAI_TTS_LANGUAGES,
  }));
};
