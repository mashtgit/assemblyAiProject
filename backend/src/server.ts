import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import { loadConfig } from "./config.js";
import { registerSecurity } from "./security.js";
import { agentsRoutes } from "./routes/agents.routes.js";
import { ttsConfigsRoutes } from "./routes/ttsConfigs.routes.js";
import authRoutes from "./routes/auth.routes.js";
import { llmModelsRoutes } from "./routes/llmModels.routes.js";
import { llmGatewayRoutes } from "./routes/llmGateway.routes.js";
import { twilioRoutes } from "./routes/twilio.routes.js";
import { saasNumbersRoutes } from "./routes/saasNumbers.routes.js";
import { twilioMediaRoutes } from "./routes/twilioMedia.routes.js";

async function main() {
  const config = loadConfig();
  const app = Fastify({ logger: true });
  // ponytail: boot identity for ghost-agent diagnosis — host + key last4 only, never the secret
  const { createHash } = await import("node:crypto");
  app.log.info(
    {
      aaiHost: config.aaiEndpointHost,
      aaiKeyLast4: config.assemblyAiApiKey ? `...${config.assemblyAiApiKey.slice(-4)}` : "MISSING",
      aaiKeyLen: config.assemblyAiApiKey.length,
      aaiKeySha: config.assemblyAiApiKey
        ? createHash("sha256").update(config.assemblyAiApiKey).digest("hex").slice(0, 16)
        : "MISSING",
      nodeEnv: config.nodeEnv,
    },
    "assemblyai config",
  );

  await app.register(cors, {
    origin: config.frontendUrl,
    credentials: true,
    methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
  });
  await registerSecurity(app);
  await app.register(cookie);
  await app.register(formbody);
  await app.register(websocket);
  // Debug request logging — only outside production (avoids logging every POST body in prod)
  if (config.nodeEnv !== "production") {
    const allHits: Array<{ ts: string; method: string; url: string; headers: unknown; query: unknown; body?: unknown }> = [];
    app.addHook("onRequest", async (req) => {
      if (req.url.includes("twilio") || req.method === "POST") {
        const entry = { ts: new Date().toISOString(), method: req.method, url: req.url, headers: req.headers, query: req.query };
        allHits.push(entry as never);
        if (allHits.length > 50) allHits.shift();
        app.log.info(entry, "incoming request");
      }
    });
    app.get("/debug/requests", async () => ({ hits: allHits.slice(-20).reverse() }));
  }
  await app.register(authRoutes, { config });
  await app.register(twilioRoutes, { config });
  await app.register(saasNumbersRoutes, { config });
  await app.register(llmModelsRoutes, { config });
  await app.register(llmGatewayRoutes, { config });
  await app.register(agentsRoutes, { config });
  await app.register(ttsConfigsRoutes, { config });
  await app.register(twilioMediaRoutes, { config });

  app.get("/healthz", async () => ({ ok: true }));

  await app.listen({ port: config.port, host: "0.0.0.0" });

  // ponytail: dynamic import like the boot snapshot below — avoids
  // constructing PrismaClient at import time (before loadConfig validates env).
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, async () => {
      app.log.info({ sig }, "shutdown");
      try {
        await app.close();
      } finally {
        try {
          const { disconnectDb } = await import("./db/client.js");
          await disconnectDb();
        } catch {
          // DB already down — still must exit.
        }
        process.exit(0);
      }
    });
  }

  // ponytail: ghost-agent diagnosis — which remote ids does THIS runtime see?
  // After listen (never delays readiness), best-effort, no secrets in output.
  try {
    const { fetchLiveAgentIds } = await import("./assemblyai/client.js");
    const live = await fetchLiveAgentIds(config);
    app.log.info({ liveAgentIds: live.map((a) => `${a.name}:${a.id.slice(0, 14)}`) }, "assemblyai boot snapshot");
  } catch (err) {
    app.log.warn({ err: String((err as Error).message) }, "assemblyai boot snapshot failed");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
