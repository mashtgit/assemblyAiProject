import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../auth/middleware.js";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { requireMembership } from "../services/membership.js";
import { moduleDenied } from "../services/policy.js";
import { recordActivity } from "../services/activity.js";

function parseName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  return name.length >= 1 && name.length <= 100 ? name : null;
}

function parseDuration(raw: unknown): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 5 && raw <= 600 ? raw : null;
}

export const servicesRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/services", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "services", "read");
    if (denied) return reply.code(404).send(denied);

    const services = await prisma.service.findMany({
      where: { businessId },
      take: 100,
      orderBy: { createdAt: "desc" },
    });
    return { services };
  });

  app.post("/api/businesses/:businessId/services", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "services", "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = parseName(body.name);
    if (name === null) {
      return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
    }
    const durationMinutes = parseDuration(body.durationMinutes);
    if (durationMinutes === null) {
      return reply.code(400).send({
        error: "durationMinutes must be an integer between 5 and 600",
        code: "invalid_duration", field: "durationMinutes",
      });
    }
    const service = await prisma.service.create({ data: { businessId, name, durationMinutes } });
    await recordActivity({
      businessId, eventType: "service.created", actorType: "user", actorId: req.userId!,
      entityType: "service", entityId: service.id, metadata: { name: service.name },
    });
    return { service };
  });

  app.put("/api/businesses/:businessId/services/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "services", "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { name?: string; durationMinutes?: number } = {};
    if (body.name !== undefined) {
      const name = parseName(body.name);
      if (name === null) {
        return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
      }
      data.name = name;
    }
    if (body.durationMinutes !== undefined) {
      const durationMinutes = parseDuration(body.durationMinutes);
      if (durationMinutes === null) {
        return reply.code(400).send({
          error: "durationMinutes must be an integer between 5 and 600",
          code: "invalid_duration", field: "durationMinutes",
        });
      }
      data.durationMinutes = durationMinutes;
    }
    if (Object.keys(data).length === 0) {
      return reply.code(400).send({ error: "no fields to update", code: "empty_update" });
    }

    try {
      const service = await prisma.service.update({ where: { id, businessId }, data });
      await recordActivity({
        businessId, eventType: "service.updated", actorType: "user", actorId: req.userId!,
        entityType: "service", entityId: service.id, metadata: { name: service.name },
      });
      return { service };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "service not found" });
      }
      throw e;
    }
  });

  app.delete("/api/businesses/:businessId/services/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "services", "write");
    if (denied) return reply.code(404).send(denied);

    const count = await prisma.appointment.count({ where: { businessId, serviceId: id } });
    if (count > 0) {
      return reply.code(409).send({ error: "service in use", code: "in_use" });
    }
    try {
      await prisma.service.delete({ where: { id, businessId } });
      await recordActivity({
        businessId, eventType: "service.deleted", actorType: "user", actorId: req.userId!,
        entityType: "service", entityId: id,
      });
      return { ok: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "service not found" });
      }
      throw e;
    }
  });
};
