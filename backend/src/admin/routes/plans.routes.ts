import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";

export const plansRoutes: FastifyPluginAsync<{ config: Config }> = async (app) => {
  app.get("/api/admin/plans", async () => {
    const plans = await prisma.crmPlan.findMany({
      orderBy: { key: "asc" },
      include: { modules: { select: { moduleKey: true } } },
    });
    return { plans };
  });
};
