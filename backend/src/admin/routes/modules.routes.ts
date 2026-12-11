import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";

export const modulesRoutes: FastifyPluginAsync<{ config: Config }> = async (app) => {
  app.get("/api/admin/modules", async () => {
    const modules = await prisma.crmModule.findMany({ orderBy: { sortOrder: "asc" } });
    return { modules };
  });
};
