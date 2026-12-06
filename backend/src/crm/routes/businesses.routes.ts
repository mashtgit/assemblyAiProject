import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../auth/middleware.js";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { requireMembership } from "../services/membership.js";
import { templateConfig, type BusinessConfig, type IndustryKey } from "../templates/index.js";

const INDUSTRIES: IndustryKey[] = ["beauty_salon", "auto_service"];

function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

function parseName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  return name.length >= 1 && name.length <= 100 ? name : null;
}

export const businessesRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses", { preHandler: guard }, async (req) => {
    const businesses = await prisma.business.findMany({
      where: { members: { some: { userId: req.userId! } } },
      orderBy: { createdAt: "asc" },
    });
    return { businesses };
  });

  app.post("/api/businesses", { preHandler: guard }, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = parseName(body.name);
    if (name === null) {
      return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
    }
    if (!INDUSTRIES.includes(body.industry as IndustryKey)) {
      return reply.code(400).send({ error: "invalid industry", code: "invalid_industry", field: "industry" });
    }
    const industry = body.industry as IndustryKey;
    const timezone = body.timezone === undefined || body.timezone === null || body.timezone === ""
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : String(body.timezone).trim();
    if (!isValidTimezone(timezone)) {
      return reply.code(400).send({ error: "invalid timezone", code: "invalid_timezone", field: "timezone" });
    }

    const business = await prisma.business.create({
      data: { userId: req.userId!, name, industry, config: templateConfig(industry, timezone) },
    });
    await prisma.businessMember.create({
      data: { businessId: business.id, userId: req.userId!, role: "owner" },
    });
    return { business };
  });

  app.put("/api/businesses/:businessId", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { name?: string; config?: BusinessConfig } = {};
    if (body.name !== undefined) {
      const name = parseName(body.name);
      if (name === null) {
        return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
      }
      data.name = name;
    }
    if (body.timezone !== undefined) {
      const timezone = typeof body.timezone === "string" ? body.timezone.trim() : "";
      if (!isValidTimezone(timezone)) {
        return reply.code(400).send({ error: "invalid timezone", code: "invalid_timezone", field: "timezone" });
      }
      data.config = { ...(membership.business.config as BusinessConfig), timezone };
    }
    if (data.name === undefined && data.config === undefined) {
      return reply.code(400).send({ error: "no fields to update", code: "empty_update" });
    }

    const business = await prisma.business.update({ where: { id: businessId }, data });
    return { business };
  });
};
