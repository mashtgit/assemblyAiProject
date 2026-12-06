import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { businessesRoutes } from "./routes/businesses.routes.js";
import { contactsRoutes } from "./routes/contacts.routes.js";

export const crmRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  await app.register(businessesRoutes, { config });
  await app.register(contactsRoutes, { config });
};
