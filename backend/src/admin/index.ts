import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { platformAdminGuard } from "./services/platform-auth.js";
import { industriesRoutes } from "./routes/industries.routes.js";
import { modulesRoutes } from "./routes/modules.routes.js";
import { plansRoutes } from "./routes/plans.routes.js";
import { templatesRoutes } from "./routes/templates.routes.js";

// Everything under /api/admin/* sits behind the platform-admin bearer guard.
export const adminRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  app.addHook("preHandler", platformAdminGuard(config));
  await app.register(templatesRoutes, { config });
  await app.register(industriesRoutes, { config });
  await app.register(modulesRoutes, { config });
  await app.register(plansRoutes, { config });
};
