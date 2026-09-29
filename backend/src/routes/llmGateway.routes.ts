import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { GATEWAY_LLM_MODELS } from "../assemblyai/gatewayModels.js";

export const llmGatewayRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  // Curated Gateway whitelist from DB (seeded); static fallback if table not yet migrated.
  app.get("/api/llm-gateway-models", { preHandler: authGuard({ secret: config.sessionSecret }) }, async () => {
    try {
      const rows = await prisma.gatewayLlmModel.findMany({ orderBy: [{ creator: "asc" }, { name: "asc" }] });
      if (rows.length > 0) {
        return { models: rows.map((m) => ({ modelId: m.modelId, name: m.name, creator: m.creator, toolUse: m.toolUse })) };
      }
    } catch {
      // ponytail: table missing (migration pending) -> static fallback, never 500 the dropdown
    }
    return { models: GATEWAY_LLM_MODELS.map((m) => ({ ...m, toolUse: true })) };
  });
};
