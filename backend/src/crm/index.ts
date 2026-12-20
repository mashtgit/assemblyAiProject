import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { registerCoreRoutes } from "./core/index.js";
import { listTemplates } from "./templates/index.js";

export const crmRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  await registerCoreRoutes(app, config);
  for (const template of listTemplates()) {
    for (const routes of template.routes ?? []) {
      await app.register(routes, { config });
    }
  }
};
