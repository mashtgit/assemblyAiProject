import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { buildMediaStreamTwiml } from "../twilio/twiml.js";
export { buildMediaStreamTwiml } from "../twilio/twiml.js";
import { twilioWebhooksRoutes, twilioHits } from "./twilioWebhooks.routes.js";
import { callsRoutes } from "./calls.routes.js";
import { mediaStreamRoutes } from "../voice/mediaStream.js";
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
