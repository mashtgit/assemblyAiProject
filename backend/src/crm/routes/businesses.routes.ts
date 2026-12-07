import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../auth/middleware.js";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { requireMembership } from "../services/membership.js";
import { templateConfig, type BusinessConfig, type IndustryKey } from "../templates/index.js";

const INDUSTRIES: IndustryKey[] = ["beauty_salon", "auto_service"];
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const STATUS_KINDS = ["active", "completed", "cancelled"] as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

type ConfigError = { error: string; code?: string; field?: string };

function validateConfig(raw: unknown): ConfigError | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "config must be an object", field: "config" };
  }
  const config = raw as Partial<BusinessConfig>;
  if (typeof config.timezone !== "string" || !isValidTimezone(config.timezone)) {
    return { error: "invalid timezone", code: "invalid_timezone", field: "timezone" };
  }
  if (!Array.isArray(config.statuses) || config.statuses.length === 0) {
    return { error: "statuses must not be empty", code: "empty_statuses", field: "statuses" };
  }
  const keys = new Set<string>();
  for (const status of config.statuses) {
    if (!status || typeof status !== "object" || typeof status.key !== "string" || !/^[a-z][a-z0-9_]*$/.test(status.key)) {
      return { error: "invalid status key", field: "statuses" };
    }
    if (keys.has(status.key)) {
      return { error: "duplicate status key", code: "duplicate_status_key", field: "statuses" };
    }
    keys.add(status.key);
    if (typeof status.label !== "string" || status.label.length < 1 || status.label.length > 50) {
      return { error: "invalid status label", field: "statuses" };
    }
    if (!STATUS_KINDS.includes(status.kind as (typeof STATUS_KINDS)[number])) {
      return { error: "invalid status kind", code: "invalid_status_kind", field: "statuses" };
    }
  }
  const hours = config.workingHours as unknown;
  if (!hours || typeof hours !== "object") {
    return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
  }
  for (const day of WEEKDAYS) {
    const ranges = (hours as Record<string, unknown>)[day];
    if (!Array.isArray(ranges)) {
      return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
    }
    for (const range of ranges) {
      const { start, end } = (range ?? {}) as { start?: unknown; end?: unknown };
      if (typeof start !== "string" || typeof end !== "string" || !HHMM.test(start) || !HHMM.test(end) || end <= start) {
        return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
      }
    }
  }
  if (!config.modules || typeof config.modules.vehicles !== "boolean") {
    return { error: "modules.vehicles must be a boolean", field: "modules" };
  }
  return null;
}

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
