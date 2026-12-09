import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../auth/middleware.js";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { INDUSTRIES, templateConfig } from "../settings/industry-templates.js";
import { type BusinessConfig, type IndustryKey } from "../settings/business-config.js";
import { isValidTimezone, parseName, validateConfig } from "../settings/validators.js";
import { requireMembership } from "../services/membership.js";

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

  app.put("/api/businesses/:businessId/config", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

    const raw = (req.body ?? {}) as Record<string, unknown>;
    const invalid = validateConfig(raw.config);
    if (invalid) {
      return reply.code(400).send(invalid);
    }
    const config = raw.config as BusinessConfig;

    const current = membership.business.config as BusinessConfig | null;
    const currentKeys = current && Array.isArray(current.statuses)
      ? current.statuses.map((status) => status.key)
      : [];
    const newKeys = new Set(config.statuses.map((status) => status.key));
    for (const key of new Set(currentKeys)) {
      if (newKeys.has(key)) continue;
      const count = await prisma.appointment.count({ where: { businessId, status: key } });
      if (count > 0) {
        return reply.code(409).send({ error: "status in use", code: "status_in_use", field: "statuses" });
      }
    }

    const business = await prisma.business.update({ where: { id: businessId }, data: { config } });
    return { business };
  });

  app.get("/api/businesses/:businessId/agents", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const agents = await prisma.agent.findMany({ where: { businessId } });
    const unassignedCount = await prisma.agent.count({ where: { businessId: null, userId: req.userId! } });
    return { agents, unassignedCount };
  });

  app.post("/api/businesses/:businessId/agents/:agentId/assign", { preHandler: guard }, async (req, reply) => {
    const { businessId, agentId } = req.params as { businessId: string; agentId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.assign !== "boolean") {
      return reply.code(400).send({ error: "assign must be a boolean", field: "assign" });
    }
    const agent = await prisma.agent.findFirst({ where: { id: agentId, userId: req.userId! } });
    if (!agent) {
      return reply.code(404).send({ error: "agent not found" });
    }
    try {
      await prisma.agent.update({
        where: { id: agentId }, data: { businessId: body.assign ? businessId : null },
      });
      return { ok: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "agent not found" });
      }
      throw e;
    }
  });
};
