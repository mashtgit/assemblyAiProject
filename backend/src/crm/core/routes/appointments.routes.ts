import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../../auth/middleware.js";
import type { Config } from "../../../config.js";
import { requireMembership } from "../services/membership.js";
import { moduleDenied } from "../services/policy.js";
import { recordActivity } from "../services/activity.js";
import {
  createAppointment,
  journalMeta,
  listFreeSlots,
  updateAppointment,
} from "../services/appointments.js";
import { serviceErrorBody } from "../services/service-result.js";
import { prisma } from "../../../db/client.js";

function optionalId(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function parseDate(raw: unknown): Date | null {
  if (typeof raw !== "string") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

export const appointmentsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.post("/api/businesses/:businessId/appointments", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "appointments", "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await createAppointment({
      businessId, actor: { kind: "user", id: req.userId! }, source: "manual",
      contactId: body.contactId, employeeId: body.employeeId, serviceId: body.serviceId,
      vehicleId: body.vehicleId, status: body.status, startsAt: body.startsAt,
      endsAt: body.endsAt, note: body.note, config: membership.business.config,
      industry: membership.business.industry,
    });
    if (!result.ok) {
      return reply.code(result.error.status).send(serviceErrorBody(result.error));
    }
    return { appointment: result.value };
  });

  app.get("/api/businesses/:businessId/slots", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "appointments", "read");
    if (denied) return reply.code(404).send(denied);

    const query = req.query as Record<string, unknown>;
    const result = await listFreeSlots({
      businessId, day: query.day, employeeId: query.employeeId, serviceId: query.serviceId,
      config: membership.business.config,
    });
    if (!result.ok) {
      return reply.code(result.error.status).send(serviceErrorBody(result.error));
    }
    return { slots: result.value };
  });

  app.get("/api/businesses/:businessId/appointments", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "appointments", "read");
    if (denied) return reply.code(404).send(denied);

    const query = req.query as Record<string, unknown>;
    const from = parseDate(query.from);
    const to = parseDate(query.to);
    const employeeId = optionalId(query.employeeId);
    const contactId = optionalId(query.contactId);
    const status = typeof query.status === "string" ? query.status.trim() : "";
    const appointments = await prisma.appointment.findMany({
      where: {
        businessId,
        ...((from || to) && { startsAt: { ...(from && { gte: from }), ...(to && { lte: to }) } }),
        ...(employeeId && { employeeId }),
        ...(contactId && { contactId }),
        ...(status && { status }),
      },
      orderBy: { startsAt: "asc" },
      take: 500,
    });
    return { appointments };
  });

  app.put("/api/businesses/:businessId/appointments/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "appointments", "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await updateAppointment({
      businessId, actor: { kind: "user", id: req.userId! }, id, fields: body,
      config: membership.business.config, industry: membership.business.industry,
    });
    if (!result.ok) {
      return reply.code(result.error.status).send(serviceErrorBody(result.error));
    }
    return { appointment: result.value };
  });

  app.delete("/api/businesses/:businessId/appointments/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "appointments", "write");
    if (denied) return reply.code(404).send(denied);

    const appointment = await prisma.appointment.findUnique({ where: { id, businessId } });
    if (!appointment) {
      return reply.code(404).send({ error: "appointment not found" });
    }
    try {
      await prisma.appointment.delete({ where: { id, businessId } });
      await recordActivity({
        businessId, eventType: "appointment.deleted", actorType: "user", actorId: req.userId!,
        entityType: "appointment", entityId: id,
        metadata: await journalMeta(businessId, appointment),
      });
      return { ok: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "appointment not found" });
      }
      throw e;
    }
  });
};
