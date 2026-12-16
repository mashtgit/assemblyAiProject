import type { FastifyPluginAsync } from "fastify";
import { Prisma } from "@prisma/client";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { parseDirectionParam, type DirectionFilter } from "../twilio/callDetails.js";
import { deleteTwilioRecording, fetchRecordingMedia, hangupTwilioCall, mapRecordingProxyError } from "../twilio/client.js";
import { buildMediaStreamTwiml, twimlResponse } from "../twilio/twiml.js";
export { buildMediaStreamTwiml } from "../twilio/twiml.js";
import { twilioWebhooksRoutes, twilioHits } from "./twilioWebhooks.routes.js";
import { callsRoutes } from "./calls.routes.js";
import { mediaStreamRoutes } from "../voice/mediaStream.js";
import { backfillCallCost } from "../twilio/callBackfill.js";
import { resolveCredsForCall } from "../twilio/resolveCreds.js";
import { buildLlm, providerFor } from "../voice/llm/resolve.js";
import { executeCrmTool } from "../crm/agent/tools/executor.js";
import type { CrmToolName } from "../crm/agent/tools/registry.js";
import { recordActivity } from "../crm/services/activity.js";
import { createByoBridge } from "../voice/byoBridge.js";
import { readTtsVoices as ttsVoiceMap } from "../voice/catalog.js";
import { createMediaStreamToken, verifyMediaStreamToken } from "../voice/mediaToken.js";

// Agent runtime (bridgeAgentUsable, loadBridgeAgent) lives in voice/agentRuntime.ts.
// Cost backfill predicate and backfillCallCost live in twilio/callBackfill.ts.
// Both are re-exported below for backward-compatible direct imports in tests.
import { bridgeAgentUsable, loadBridgeAgent } from "../voice/agentRuntime.js";
export { bridgeAgentUsable, loadBridgeAgent };
export { shouldBackfillCost } from "../twilio/callBackfill.js";

export const twilioMediaRoutes: FastifyPluginAsync<{ config: Config }> = async (
  app,
  { config },
) => {
  await app.register(twilioWebhooksRoutes, { config });
  await app.register(callsRoutes, { config });
  await app.register(mediaStreamRoutes, { config });

  if (config.nodeEnv !== "production") {
    app.get("/debug/twilio-hits", async () => {
      return { hits: twilioHits.slice(-20).reverse() };
    });
    app.get("/debug/calls", async (req) => {
      const all = await prisma.call.findMany({ orderBy: { createdAt: 'desc' }, take: 10 });
      return { calls: all };
    });
  }
};
