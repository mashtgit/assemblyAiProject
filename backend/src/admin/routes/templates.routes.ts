import type { FastifyPluginAsync } from "fastify";
import type { Prisma } from "@prisma/client";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { defaultTemplateConfig, getTemplate, validateTemplateConfigForIndustry } from "../../crm/templates/index.js";
import type { ConfigError } from "../../crm/core/settings/validators.js";
import { normalizeConfig } from "../../crm/core/services/schedule.js";
import {
  deriveTemplateModules,
  validateTemplateModules,
  type TemplateModuleInput,
} from "../services/template-draft.js";

/** Payloads are already validated: only these fields reach the database. */
function toModuleInputs(raw: unknown): TemplateModuleInput[] {
  return (raw as Array<{ moduleKey: string; enabled?: unknown }>).map((row) => ({
    moduleKey: row.moduleKey,
    enabled: row.enabled === true,
  }));
}

function configErrorBody(err: ConfigError) {
  return { error: err.error, code: err.code ?? "template_validation_failed", field: err.field };
}

/** A draft that fails validation cannot become customer-visible. */
function publishErrorBody(err: ConfigError) {
  return { error: err.error, code: "template_validation_failed", field: err.field };
}

export const templatesRoutes: FastifyPluginAsync<{ config: Config }> = async (app) => {
  // Admin template list for the Super Admin UI (guarded plugin-wide).
  // Lifecycle is version state: the latest version decides what customers see.
  app.get("/api/admin/templates", async () => {
    const templates = await prisma.crmTemplate.findMany({
      orderBy: { createdAt: "asc" },
      include: { versions: { orderBy: { version: "desc" }, include: { modules: true } } },
    });
    return {
      templates: templates.map((template) => {
        const latest = template.versions[0] ?? null;
        return {
          id: template.id,
          key: template.key,
          name: template.name,
          industryKey: template.industryKey,
          lifecycle: latest?.lifecycle ?? "draft",
          version: latest?.version ?? null,
          versionId: latest?.id ?? null,
          versions: template.versions.map((v) => ({
            id: v.id,
            version: v.version,
            lifecycle: v.lifecycle,
            config: v.config,
            modules: v.modules.map((m) => ({ moduleKey: m.moduleKey, enabled: m.enabled })),
          })),
        };
      }),
    };
  });

  // Create-only: a template key identifies one immutable template. New content
  // goes in a new draft version, so a duplicate key can never rewrite history.
  app.post("/api/admin/templates", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const key = typeof body.key === "string" ? body.key.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!key || !name) {
      return reply.code(400).send({ error: "key and name are required", field: "key" });
    }
    if (!getTemplate(typeof body.industryKey === "string" ? body.industryKey.trim() : "")) {
      return reply.code(400).send({ error: "invalid industry", code: "invalid_industry", field: "industryKey" });
    }
    const industryKey = (body.industryKey as string).trim();

    const existing = await prisma.crmTemplate.findUnique({ where: { key } });
    if (existing) {
      return reply.code(409).send({ error: "template key already exists", code: "template_key_exists", field: "key" });
    }

    const config = body.config === undefined
      ? structuredClone(getTemplate(industryKey)!.defaultConfig())
      : body.config;
    const configError = validateTemplateConfigForIndustry(industryKey, config);
    if (configError) return reply.code(400).send(configErrorBody(configError));

    let modules: TemplateModuleInput[];
    if (body.modules === undefined) {
      modules = deriveTemplateModules(industryKey);
    } else {
      // Validate the raw payload first: toModuleInputs coerces values.
      const rawError = await validateTemplateModules(prisma, industryKey, body.modules);
      if (rawError) return reply.code(400).send(configErrorBody(rawError));
      modules = toModuleInputs(body.modules);
    }
    // Validate the final set regardless of source: derived/copy paths must
    // not persist a draft that can never be published.
    const moduleError = await validateTemplateModules(prisma, industryKey, modules);
    if (moduleError) return reply.code(400).send(configErrorBody(moduleError));

    try {
      const created = await prisma.$transaction(async (tx) => {
        const template = await tx.crmTemplate.create({ data: { key, name, industryKey } });
        const version = await tx.crmTemplateVersion.create({
          data: {
            templateId: template.id,
            version: 1,
            lifecycle: "draft",
            config: config as Prisma.InputJsonValue,
          },
        });
        await tx.crmTemplateModule.createMany({
          data: modules.map((m) => ({
            versionId: version.id,
            moduleKey: m.moduleKey,
            enabled: m.enabled,
          })),
        });
        return { template, version };
      });
      return created;
    } catch (err) {
      // Concurrent duplicate key: preflight above cannot see uncommitted rows.
      if ((err as { code?: string }).code === "P2002") {
        return reply.code(409).send({ error: "template key already exists", code: "template_key_exists", field: "key" });
      }
      throw err;
    }
  });

  // Explicit new draft: copies the latest version's config and module defaults
  // unless the caller supplies its own. Publishing stays a separate action.
  app.post("/api/admin/templates/:id/versions", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;

    const template = await prisma.crmTemplate.findUnique({ where: { id } });
    if (!template) return reply.code(404).send({ error: "template not found" });
    if (!getTemplate(template.industryKey)) {
      return reply.code(400).send({ error: "invalid industry", code: "invalid_industry", field: "industryKey" });
    }

    const latest = await prisma.crmTemplateVersion.findFirst({
      where: { templateId: id },
      orderBy: { version: "desc" },
      include: { modules: true },
    });
    if (!latest) return reply.code(404).send({ error: "template has no version to copy" });

    const config = body.config === undefined
      ? normalizeConfig(latest.config as Record<string, unknown>)
      : body.config;
    const configError = validateTemplateConfigForIndustry(template.industryKey, config);
    if (configError) return reply.code(400).send(configErrorBody(configError));

    let modules: TemplateModuleInput[];
    if (body.modules === undefined) {
      modules = latest.modules.map((m) => ({ moduleKey: m.moduleKey, enabled: m.enabled }));
    } else {
      const moduleError = await validateTemplateModules(prisma, template.industryKey, body.modules);
      if (moduleError) return reply.code(400).send(configErrorBody(moduleError));
      modules = toModuleInputs(body.modules);
    }
    // Copied defaults are revalidated too: never persist an unpublishable draft.
    const finalModuleError = await validateTemplateModules(prisma, template.industryKey, modules);
    if (finalModuleError) return reply.code(400).send(configErrorBody(finalModuleError));

    const version = await prisma.$transaction(async (tx) => {
      const created = await tx.crmTemplateVersion.create({
        data: {
          templateId: id,
          version: latest.version + 1,
          lifecycle: "draft",
          config: config as Prisma.InputJsonValue,
        },
      });
      await tx.crmTemplateModule.createMany({
        data: modules.map((m) => ({
          versionId: created.id,
          moduleKey: m.moduleKey,
          enabled: m.enabled,
        })),
      });
      return created;
    });
    return { version };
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
      include: { modules: true },
    });
    return { versions };
  });

  app.patch("/api/admin/templates/:id/versions/:versionId/publish", async (req, reply) => {
    const { id, versionId } = req.params as { id: string; versionId: string };
    const version = await prisma.crmTemplateVersion.findUnique({
      where: { id: versionId },
      include: { modules: true, template: true },
    });
    if (!version || version.templateId !== id) {
      return reply.code(404).send({ error: "template version not found" });
    }
    if (version.lifecycle !== "draft") {
      return reply.code(409).send({ error: "only draft versions can be published", code: "invalid_transition" });
    }

    const configError = validateTemplateConfigForIndustry(version.template.industryKey, version.config);
    if (configError) return reply.code(409).send(publishErrorBody(configError));
    const moduleError = await validateTemplateModules(
      prisma,
      version.template.industryKey,
      version.modules,
    );
    if (moduleError) return reply.code(409).send(publishErrorBody(moduleError));

    // Conditional write: a concurrent archive must not be undone by this publish.
    const published = await prisma.crmTemplateVersion.updateMany({
      where: { id: versionId, lifecycle: "draft" },
      data: { lifecycle: "published" },
    });
    if (published.count === 0) {
      return reply.code(409).send({ error: "only draft versions can be published", code: "invalid_transition" });
    }
    const updated = await prisma.crmTemplateVersion.findUnique({ where: { id: versionId } });
    return { version: updated };
  });

  app.patch("/api/admin/templates/:id/versions/:versionId/archive", async (req, reply) => {
    const { id, versionId } = req.params as { id: string; versionId: string };
    const version = await prisma.crmTemplateVersion.findUnique({ where: { id: versionId } });
    if (!version || version.templateId !== id) {
      return reply.code(404).send({ error: "template version not found" });
    }
    if (version.lifecycle === "archived") {
      return reply.code(409).send({ error: "template version is already archived", code: "invalid_transition" });
    }
    // Conditional write: archived is terminal, a concurrent archive wins once.
    const archived = await prisma.crmTemplateVersion.updateMany({
      where: { id: versionId, lifecycle: { not: "archived" } },
      data: { lifecycle: "archived" },
    });
    if (archived.count === 0) {
      return reply.code(409).send({ error: "template version is already archived", code: "invalid_transition" });
    }
    const updated = await prisma.crmTemplateVersion.findUnique({ where: { id: versionId } });
    return { version: updated };
  });
};
