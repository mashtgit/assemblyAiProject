import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../../auth/middleware.js";
import type { Config } from "../../../config.js";
import { prisma } from "../../../db/client.js";
import { requireMembership } from "../services/membership.js";
import { moduleDenied } from "../services/policy.js";
import { parseName } from "../services/name.js";
import { recordActivity } from "../services/activity.js";

function parseSpecialization(raw: unknown): string | null {
  return typeof raw === "string" ? raw.trim() || null : null;
}

/** undefined = поля нет; null = невалидный тип; иначе — дедуплицированный список. */
function parseServiceIds(raw: unknown): string[] | undefined | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) return null;
  return [...new Set(raw.map((v) => v.trim()).filter(Boolean))];
}

async function servicesInBusiness(businessId: string, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  const found = await prisma.service.findMany({
    where: { businessId, id: { in: ids } },
    select: { id: true },
  });
  return found.length === ids.length;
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
      include: { services: { select: { serviceId: true } } },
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
    const serviceIds = parseServiceIds(body.serviceIds);
    if (serviceIds === null) {
      return reply.code(400).send({ error: "serviceIds must be an array of strings", field: "serviceIds" });
    }
    if (serviceIds !== undefined && !(await servicesInBusiness(businessId, serviceIds))) {
      return reply.code(404).send({ error: "service not found", field: "serviceIds" });
    }
    const employee = await prisma.employee.create({
      data: { businessId, name, specialization: parseSpecialization(body.specialization) },
    });
    if (serviceIds?.length) {
      await prisma.employeeService.createMany({
        data: serviceIds.map((serviceId) => ({ businessId, employeeId: employee.id, serviceId })),
      });
    }
    await recordActivity({
      businessId, eventType: "employee.created", actorType: "user", actorId: req.userId!,
      entityType: "employee", entityId: employee.id, metadata: { name: employee.name },
    });
    return { employee: { ...employee, services: (serviceIds ?? []).map((serviceId) => ({ serviceId })) } };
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
    const serviceIds = parseServiceIds(body.serviceIds);
    if (serviceIds === null) {
      return reply.code(400).send({ error: "serviceIds must be an array of strings", field: "serviceIds" });
    }
    if (serviceIds !== undefined && !(await servicesInBusiness(businessId, serviceIds))) {
      return reply.code(404).send({ error: "service not found", field: "serviceIds" });
    }
    if (Object.keys(data).length === 0 && serviceIds === undefined) {
      return reply.code(400).send({ error: "no fields to update", code: "empty_update" });
    }

    try {
      // employee.update first: P2025 must 404 before any link replacement.
      const employee = await prisma.$transaction(async (tx) => {
        const updated = await tx.employee.update({ where: { id, businessId }, data });
        if (serviceIds !== undefined) {
          await tx.employeeService.deleteMany({ where: { businessId, employeeId: id } });
          if (serviceIds.length > 0) {
            await tx.employeeService.createMany({
              data: serviceIds.map((serviceId) => ({ businessId, employeeId: id, serviceId })),
            });
          }
        }
        return updated;
      });
      const services = await prisma.employeeService.findMany({
        where: { businessId, employeeId: id },
        select: { serviceId: true },
      });
      await recordActivity({
        businessId, eventType: "employee.updated", actorType: "user", actorId: req.userId!,
        entityType: "employee", entityId: employee.id, metadata: { name: employee.name },
      });
      return { employee: { ...employee, services } };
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
