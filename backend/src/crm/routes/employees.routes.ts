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

function parseSpecialization(raw: unknown): string | null {
  return typeof raw === "string" ? raw.trim() || null : null;
}

export const employeesRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/employees", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "staff", "read");
    if (denied) return reply.code(404).send(denied);

    const employees = await prisma.employee.findMany({
      where: { businessId },
      take: 100,
      orderBy: { createdAt: "desc" },
    });
    return { employees };
  });

  app.post("/api/businesses/:businessId/employees", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "staff", "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = parseName(body.name);
    if (name === null) {
      return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
    }
    const employee = await prisma.employee.create({
      data: { businessId, name, specialization: parseSpecialization(body.specialization) },
    });
    await recordActivity({
      businessId, eventType: "employee.created", actorType: "user", actorId: req.userId!,
      entityType: "employee", entityId: employee.id, metadata: { name: employee.name },
    });
    return { employee };
  });

  app.put("/api/businesses/:businessId/employees/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "staff", "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { name?: string; specialization?: string | null } = {};
    if (body.name !== undefined) {
      const name = parseName(body.name);
      if (name === null) {
        return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
      }
      data.name = name;
    }
    if (body.specialization !== undefined) {
      data.specialization = parseSpecialization(body.specialization);
    }
    if (Object.keys(data).length === 0) {
      return reply.code(400).send({ error: "no fields to update", code: "empty_update" });
    }

    try {
      const employee = await prisma.employee.update({ where: { id, businessId }, data });
      await recordActivity({
        businessId, eventType: "employee.updated", actorType: "user", actorId: req.userId!,
        entityType: "employee", entityId: employee.id, metadata: { name: employee.name },
      });
      return { employee };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "employee not found" });
      }
      throw e;
    }
  });

  app.delete("/api/businesses/:businessId/employees/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "staff", "write");
    if (denied) return reply.code(404).send(denied);

    const count = await prisma.appointment.count({ where: { businessId, employeeId: id } });
    if (count > 0) {
      return reply.code(409).send({ error: "employee in use", code: "in_use" });
    }
    try {
      await prisma.employee.delete({ where: { id, businessId } });
      await recordActivity({
        businessId, eventType: "employee.deleted", actorType: "user", actorId: req.userId!,
        entityType: "employee", entityId: id,
      });
      return { ok: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "employee not found" });
      }
      throw e;
    }
  });
};
