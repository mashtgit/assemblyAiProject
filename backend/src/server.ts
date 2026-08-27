import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import { loadConfig } from "./config.js";
import { agentsRoutes } from "./routes/agents.routes.js";
import authRoutes from "./routes/auth.routes.js";
import { llmModelsRoutes } from "./routes/llmModels.routes.js";
import { twilioRoutes } from "./routes/twilio.routes.js";
import { twilioMediaRoutes } from "./routes/twilioMedia.routes.js";

async function main() {
  const config = loadConfig();
  const app = Fastify({ logger: true });

  await app.register(cors, {
    origin: config.frontendUrl,
    credentials: true,
  });
  await app.register(cookie);
  await app.register(formbody);
  await app.register(websocket);
  await app.register(authRoutes, { config });
  await app.register(twilioRoutes, { config });
  await app.register(llmModelsRoutes, { config });
  await app.register(agentsRoutes, { config });
  await app.register(twilioMediaRoutes, { config });

  await app.listen({ port: config.port, host: "0.0.0.0" });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
