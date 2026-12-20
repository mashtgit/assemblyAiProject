import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../../auth/middleware.js";
import type { Config } from "../../../config.js";
import { prisma } from "../../../db/client.js";
import { getTemplate, validateBusinessConfig } from "../../templates/index.js";
import { type BusinessConfig } from "../settings/business-config.js";
import { isValidTimezone } from "../settings/validators.js";
import { parseName } from "../services/name.js";
import { type Actor, type ModuleKey } from "../services/authorization.js";
import { applyTemplate } from "../services/apply-template.js";
import { requireMembership } from "../services/membership.js";
import { normalizeConfig } from "../services/schedule.js";
import { DEFAULT_PLAN_KEY, evaluateModules } from "../services/policy.js";

export const businessesRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  // Legacy rows (per-day workingHours) are served in the schedule shape on read.
  function withNormalizedConfig<T extends { config?: unknown }>(business: T): T {
    const raw = business.config;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return business;
    return { ...business, config: normalizeConfig(raw as Record<string, unknown>) };
  }

  app.get("/api/businesses", { preHandler: guard }, async (req) => {
    const businesses = await prisma.business.findMany({
      where: { members: { some: { userId: req.userId! } } },
      orderBy: { createdAt: "asc" },
    });
    return { businesses: businesses.map(withNormalizedConfig) };
  });

  // Published template versions for the Create-New-CRM wizard: one row per
  // template, always the newest published version; POST /api/businesses
  // re-checks the chosen version is published.
  app.get("/api/templates", { preHandler: guard }, async () => {
    const templates = await prisma.crmTemplate.findMany({
      where: { versions: { some: { lifecycle: "published" } } },
      orderBy: { createdAt: "asc" },
      include: {
        versions: {
          where: { lifecycle: "published" },
          orderBy: [{ version: "desc" }, { createdAt: "desc" }],
          take: 1,
        },
      },
    });
    return {
      templates: templates.map((template) => ({
        id: template.id,
        key: template.key,
        name: template.name,
        industryKey: template.industryKey,
        version: template.versions[0]?.version ?? null,
        versionId: template.versions[0]?.id ?? null,
      })),
    };
  });

  app.post("/api/businesses", { preHandler: guard }, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = parseName(body.name);
    if (name === null) {
      return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
    }
    if (!getTemplate(typeof body.industry === "string" ? body.industry.trim() : "")) {
      return reply.code(400).send({ error: "invalid industry", code: "invalid_industry", field: "industry" });
    }
    const industry = (body.industry as string).trim();
    const timezone = body.timezone === undefined || body.timezone === null || body.timezone === ""
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : String(body.timezone).trim();
    if (!isValidTimezone(timezone)) {
      return reply.code(400).send({ error: "invalid timezone", code: "invalid_timezone", field: "timezone" });
    }

    // Resolve the template version: explicit id or latest published for the industry.
    const explicitId = typeof body.templateVersionId === "string" && body.templateVersionId.trim() !== "";
    const version = explicitId
      ? await prisma.crmTemplateVersion.findUnique({
          where: { id: String(body.templateVersionId).trim() },
          include: { template: true },
        })
      : await prisma.crmTemplateVersion.findFirst({
          where: { lifecycle: "published", template: { industryKey: industry } },
          orderBy: [{ createdAt: "desc" }, { version: "desc" }],
          include: { template: true },
        });
    if (!version || version.lifecycle !== "published" || version.template.industryKey !== industry) {
      return reply.code(400).send({
        error: "no published template for this industry",
        code: "no_published_template",
      });
    }
    const stored = version.config as BusinessConfig & { modules?: unknown };
    delete stored.modules;
    const config: BusinessConfig = { ...normalizeConfig(stored as unknown as Record<string, unknown>), timezone };
    const invalidConfig = validateBusinessConfig(industry, config);
    if (invalidConfig) {
      return reply.code(400).send(invalidConfig);
    }

    const business = await prisma.$transaction(async (tx) => {
      const created = await tx.business.create({
        data: { userId: req.userId!, name, industry, config, planId: DEFAULT_PLAN_KEY },
      });
      await tx.businessMember.create({
        data: { businessId: created.id, userId: req.userId!, role: "owner" },
      });
      await applyTemplate(tx, created.id, version.id);
      return created;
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
    return { business: withNormalizedConfig(business) };
  });

  app.put("/api/businesses/:businessId/config", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

    const raw = (req.body ?? {}) as Record<string, unknown>;
    const invalid = validateBusinessConfig(membership.business.industry, raw.config);
    if (invalid) {
      return reply.code(400).send(invalid);
    }
    // The legacy `modules` mirror field was removed from the config shape;
    // strip it if an old client still sends it so it never persists again.
    const rawConfig = raw.config as BusinessConfig & { modules?: unknown };
    delete rawConfig.modules;
    const config: BusinessConfig = rawConfig;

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

    const business = await prisma.$transaction(async (tx) => {
      const updated = await tx.business.update({ where: { id: businessId }, data: { config } });

      // Keep the AppointmentStatus catalog in sync with the config statuses.
      await tx.appointmentStatus.deleteMany({
        where: { businessId, key: { notIn: [...newKeys] } },
      });
      for (const [index, status] of config.statuses.entries()) {
        const isFinal = status.kind === "completed" || status.kind === "cancelled";
        await tx.appointmentStatus.upsert({
          where: { businessId_key: { businessId, key: status.key } },
          update: { label: status.label, kind: status.kind, isFinal, sortOrder: index },
          create: { businessId, key: status.key, label: status.label, kind: status.kind, isFinal, sortOrder: index },
        });
      }

      return updated;
    });

    return { business };
  });

  app.delete("/api/businesses/:businessId", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership || membership.role !== "owner") {
      return reply.code(404).send({ error: "business not found" });
    }

    // FK-safe order: template pre-cleanup (auto: repair orders) -> core
    // appointments -> template post-cleanup (auto: vehicles) -> agent unbind ->
    // business delete (cascades the rest; agents use SetNull).
    await prisma.$transaction(async (tx) => {
      const template = getTemplate(membership.business.industry);
      await template?.cleanupBeforeAppointments?.(tx, businessId);
      await tx.appointment.deleteMany({ where: { businessId } });
      await template?.cleanupAfterAppointments?.(tx, businessId);
      await tx.agent.updateMany({ where: { businessId }, data: { businessId: null } });
      await tx.business.delete({ where: { id: businessId } });
    });
    return { ok: true };
  });

  app.get("/api/businesses/:businessId/modules", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const registry = await prisma.crmModule.findMany({ orderBy: { sortOrder: "asc" } });
    const actor: Actor = { kind: "user", id: req.userId! };
    const keys = registry.map((m) => m.key as ModuleKey);
    const access = await evaluateModules(membership, actor, keys, "read");
    return {
      modules: registry.map((m) => {
        const decision = access[m.key];
        return {
          key: m.key,
          label: m.label,
          allowed: decision?.allowed ?? false,
          reason: decision?.reason ?? "incompatible",
        };
      }),
    };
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
