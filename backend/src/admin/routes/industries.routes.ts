import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";

export const industriesRoutes: FastifyPluginAsync<{ config: Config }> = async (app) => {
  app.get("/api/admin/industries", async () => {
    const industries = await prisma.industry.findMany({ orderBy: { key: "asc" } });
    return { industries };
  });
};
