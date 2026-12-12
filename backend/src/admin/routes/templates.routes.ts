import type { FastifyPluginAsync } from "fastify";
import type { Prisma } from "@prisma/client";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { INDUSTRIES, INDUSTRY_TEMPLATES } from "../../crm/settings/industry-templates.js";
import type { IndustryKey } from "../../crm/settings/business-config.js";

export const templatesRoutes: FastifyPluginAsync<{ config: Config }> = async (app) => {
  // Admin template list for the Super Admin UI (guarded plugin-wide).
  app.get("/api/admin/templates", async () => {
    const templates = await prisma.crmTemplate.findMany({
      orderBy: { createdAt: "asc" },
      include: { versions: { orderBy: { version: "desc" }, take: 1 } },
    });
    return {
      templates: templates.map((template) => ({
        id: template.id,
        key: template.key,
        name: template.name,
        industryKey: template.industryKey,
        lifecycle: template.lifecycle,
        version: template.versions[0]?.version ?? null,
        versionId: template.versions[0]?.id ?? null,
      })),
    };
  });

  app.post("/api/admin/templates", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const key = typeof body.key === "string" ? body.key.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!key || !name) {
      return reply.code(400).send({ error: "key and name are required", field: "key" });
    }
    if (!INDUSTRIES.includes(body.industryKey as IndustryKey)) {
      return reply.code(400).send({ error: "invalid industry", code: "invalid_industry", field: "industryKey" });
    }
    const industryKey = body.industryKey as IndustryKey;
    const supplied = body.config as Record<string, unknown> | undefined;
    const config = (supplied && typeof supplied === "object" && !Array.isArray(supplied)
      ? (() => { const cleaned = { ...supplied }; delete cleaned.modules; return cleaned; })()
      : body.config === undefined
        ? structuredClone(INDUSTRY_TEMPLATES[industryKey])
        : body.config) as Prisma.InputJsonValue;

    const existing = await prisma.crmTemplate.findUnique({ where: { key } });
    if (!existing) {
      const template = await prisma.crmTemplate.create({
        data: { key, name, industryKey, lifecycle: "draft" },
      });
      const version = await prisma.crmTemplateVersion.create({
        data: { templateId: template.id, version: 1, config },
      });
      return { template, version };
    }
    // New immutable version on the same key; lifecycle (and applied businesses) stay as they are.
    const last = await prisma.crmTemplateVersion.findFirst({
      where: { templateId: existing.id },
      orderBy: { version: "desc" },
    });
    const version = await prisma.crmTemplateVersion.create({
      data: { templateId: existing.id, version: (last?.version ?? 0) + 1, config },
    });
    return { template: existing, version };
  });

  app.patch("/api/admin/templates/:id/publish", async (req, reply) => {
    const { id } = req.params as { id: string };
    const template = await prisma.crmTemplate.findUnique({ where: { id } });
    if (!template) {
      return reply.code(404).send({ error: "template not found" });
    }
    if (template.lifecycle !== "draft") {
      return reply.code(409).send({ error: "only draft templates can be published", code: "invalid_transition" });
    }
    const updated = await prisma.crmTemplate.update({ where: { id }, data: { lifecycle: "published" } });
    return { template: updated };
  });

  app.patch("/api/admin/templates/:id/archive", async (req, reply) => {
    const { id } = req.params as { id: string };
    const template = await prisma.crmTemplate.findUnique({ where: { id } });
    if (!template) {
      return reply.code(404).send({ error: "template not found" });
    }
    if (template.lifecycle === "archived") {
      return reply.code(409).send({ error: "template is already archived", code: "invalid_transition" });
    }
    const updated = await prisma.crmTemplate.update({ where: { id }, data: { lifecycle: "archived" } });
    return { template: updated };
  });

  app.get("/api/admin/templates/:id/versions", async (req, reply) => {
    const { id } = req.params as { id: string };
    const template = await prisma.crmTemplate.findUnique({ where: { id } });
    if (!template) {
      return reply.code(404).send({ error: "template not found" });
    }
    const versions = await prisma.crmTemplateVersion.findMany({
      where: { templateId: id },
      orderBy: { version: "asc" },
    });
    return { versions };
  });
};
