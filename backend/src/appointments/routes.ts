import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../auth/middleware.js";
import type { Config } from "../config.js";
import { activeStatusKeys, type BusinessConfig, type Weekday } from "../crm/templates/index.js";
import { requireMembership } from "../crm/services/membership.js";
import { recordActivity } from "../crm/services/activity.js";
import { assertSameBusiness } from "../crm/services/tenant-scope.js";
import { prisma } from "../db/client.js";
import { addDays, computeFreeSlots, zonedWallToUtc } from "./slots.js";
import { findConflict } from "./service.js";

const weekdayByLabel: Record<string, Weekday> = {
  Sun: "sun", Mon: "mon", Tue: "tue", Wed: "wed",
  Thu: "thu", Fri: "fri", Sat: "sat",
};

function optionalId(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function parseDate(raw: unknown): Date | null {
  if (typeof raw !== "string") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Journal display snapshot: names are copied at event time so the journal
// survives deletion of the appointment (and of its contact/employee/service).
async function journalMeta(
  businessId: string,
  appt: { contactId: string; employeeId: string | null; serviceId: string | null; status: string },
): Promise<Record<string, unknown>> {
  try {
    const [contact, employee, service] = await Promise.all([
      appt.contactId
        ? prisma.contact.findFirst({ where: { id: appt.contactId, businessId }, select: { name: true } })
        : null,
      appt.employeeId
        ? prisma.employee.findFirst({ where: { id: appt.employeeId, businessId }, select: { name: true } })
        : null,
      appt.serviceId
        ? prisma.service.findFirst({ where: { id: appt.serviceId, businessId }, select: { name: true } })
        : null,
    ]);
    return {
      status: appt.status,
      contactName: contact?.name,
      employeeName: employee?.name,
      serviceName: service?.name,
    };
  } catch {
    return { status: appt.status };
  }
}

export const appointmentsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.post("/api/businesses/:businessId/appointments", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const contactId = typeof body.contactId === "string" ? body.contactId.trim() : "";
    if (!contactId) {
      return reply.code(400).send({ error: "contactId is required", field: "contactId" });
    }
    if (!await assertSameBusiness(membership, "contact", contactId)) {
      return reply.code(404).send({ error: "contact not found", code: "contact_not_found", field: "contactId" });
    }

    const employeeId = optionalId(body.employeeId);
    if (employeeId === undefined) {
      return reply.code(400).send({ error: "invalid employeeId", field: "employeeId" });
    }
    const serviceId = optionalId(body.serviceId);
    if (serviceId === undefined) {
      return reply.code(400).send({ error: "invalid serviceId", field: "serviceId" });
    }
    const vehicleId = optionalId(body.vehicleId);
    if (vehicleId === undefined) {
      return reply.code(400).send({ error: "invalid vehicleId", field: "vehicleId" });
    }
    if (employeeId && !await assertSameBusiness(membership, "employee", employeeId)) {
      return reply.code(404).send({ error: "employee not found", code: "employee_not_found", field: "employeeId" });
    }
    if (serviceId && !await assertSameBusiness(membership, "service", serviceId)) {
      return reply.code(404).send({ error: "service not found", code: "service_not_found", field: "serviceId" });
    }
    if (vehicleId && !await assertSameBusiness(membership, "vehicle", vehicleId)) {
      return reply.code(404).send({ error: "vehicle not found", code: "vehicle_not_found", field: "vehicleId" });
    }

    const statuses = (membership.business.config as { statuses?: { key?: unknown }[] } | null)?.statuses;
    const status = typeof body.status === "string" ? body.status : "";
    if (!Array.isArray(statuses) || !statuses.some((s) => s && typeof s.key === "string" && s.key === status)) {
      return reply.code(400).send({ error: "invalid status", code: "invalid_status", field: "status" });
    }

    const startsAt = parseDate(body.startsAt);
    const endsAt = parseDate(body.endsAt);
    if (!startsAt || !endsAt || endsAt <= startsAt) {
      return reply.code(400).send({ error: "invalid range", code: "invalid_range", field: "startsAt" });
    }

    if (await findConflict({ businessId, employeeId, startsAt, endsAt })) {
      return reply.code(409).send({ error: "slot taken", code: "slot_taken", field: "startsAt" });
    }

    const note = typeof body.note === "string" ? body.note.trim() || null : null;
    const appointment = await prisma.appointment.create({
      data: {
        businessId, contactId, employeeId, serviceId, vehicleId, status,
        startsAt, endsAt, source: "manual", note,
      },
    });
    await recordActivity({
      businessId, eventType: "appointment.created", actorType: "user", actorId: req.userId!,
      entityType: "appointment", entityId: appointment.id,
      metadata: await journalMeta(businessId, appointment),
    });
    return { appointment };
  });

  app.get("/api/businesses/:businessId/slots", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

    const query = req.query as Record<string, unknown>;
    const day = typeof query.day === "string" ? query.day : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
      return reply.code(400).send({ error: "invalid day", code: "invalid_day", field: "day" });
    }
    const employeeId = typeof query.employeeId === "string" ? query.employeeId.trim() : "";
    if (!employeeId) {
      return reply.code(400).send({ error: "employeeId is required", code: "employee_required", field: "employeeId" });
    }

    const config = membership.business.config as BusinessConfig;
    const serviceId = optionalId(query.serviceId);
    if (serviceId === undefined) {
      return reply.code(400).send({ error: "invalid serviceId", field: "serviceId" });
    }
    let durationMinutes = 30;
    if (serviceId) {
      const service = await prisma.service.findFirst({ where: { id: serviceId, businessId } });
      if (!service) {
        return reply.code(404).send({ error: "service not found", code: "service_not_found", field: "serviceId" });
      }
      durationMinutes = service.durationMinutes;
    }

    const localNoon = zonedWallToUtc(day, "12:00", config.timezone);
    const label = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: config.timezone }).format(localNoon);
    const weekday = weekdayByLabel[label] ?? "mon";

    const busy = await prisma.appointment.findMany({
      where: {
        businessId, employeeId,
        status: { in: activeStatusKeys(config) },
        startsAt: {
          gte: zonedWallToUtc(day, "00:00", config.timezone),
          lt: zonedWallToUtc(addDays(day, 1), "00:00", config.timezone),
        },
      },
    });
    const slots = computeFreeSlots({
      day,
      workingHours: config.workingHours[weekday] ?? [],
      busy,
      durationMinutes,
      timeZone: config.timezone,
    });
    return { slots };
  });

  app.get("/api/businesses/:businessId/appointments", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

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

    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = await prisma.appointment.findUnique({ where: { id, businessId } });
    if (!current) {
      return reply.code(404).send({ error: "appointment not found" });
    }

    const data: {
      contactId?: string; employeeId?: string | null; serviceId?: string | null;
      vehicleId?: string | null; status?: string; startsAt?: Date; endsAt?: Date;
      note?: string | null;
    } = {};
    if ("contactId" in body) {
      const contactId = typeof body.contactId === "string" ? body.contactId.trim() : "";
      if (!contactId) {
        return reply.code(400).send({ error: "contactId is required", field: "contactId" });
      }
      if (!await assertSameBusiness(membership, "contact", contactId)) {
        return reply.code(404).send({ error: "contact not found", code: "contact_not_found", field: "contactId" });
      }
      data.contactId = contactId;
    }
    if ("employeeId" in body) {
      // empty string means unassigned: findConflict(null) skips the count instead of counting all employees
      const employeeId = optionalId(body.employeeId);
      if (employeeId === undefined) {
        data.employeeId = null;
      } else if (employeeId && !await assertSameBusiness(membership, "employee", employeeId)) {
        return reply.code(404).send({ error: "employee not found", code: "employee_not_found", field: "employeeId" });
      } else {
        data.employeeId = employeeId;
      }
    }
    if ("serviceId" in body) {
      const serviceId = optionalId(body.serviceId);
      if (serviceId === undefined) {
        data.serviceId = null;
      } else if (serviceId && !await assertSameBusiness(membership, "service", serviceId)) {
        return reply.code(404).send({ error: "service not found", code: "service_not_found", field: "serviceId" });
      } else {
        data.serviceId = serviceId;
      }
    }
    if ("vehicleId" in body) {
      const vehicleId = optionalId(body.vehicleId);
      if (vehicleId === undefined) {
        data.vehicleId = null;
      } else if (vehicleId && !await assertSameBusiness(membership, "vehicle", vehicleId)) {
        return reply.code(404).send({ error: "vehicle not found", code: "vehicle_not_found", field: "vehicleId" });
      } else {
        data.vehicleId = vehicleId;
      }
    }
    if ("status" in body) {
      const statuses = (membership.business.config as { statuses?: { key?: unknown }[] } | null)?.statuses;
      const status = typeof body.status === "string" ? body.status : "";
      if (!Array.isArray(statuses) || !statuses.some((s) => s && typeof s.key === "string" && s.key === status)) {
        return reply.code(400).send({ error: "invalid status", code: "invalid_status", field: "status" });
      }
      data.status = status;
    }
    if ("startsAt" in body) {
      const startsAt = parseDate(body.startsAt);
      if (!startsAt) {
        return reply.code(400).send({ error: "invalid range", code: "invalid_range", field: "startsAt" });
      }
      data.startsAt = startsAt;
    }
    if ("endsAt" in body) {
      const endsAt = parseDate(body.endsAt);
      if (!endsAt) {
        return reply.code(400).send({ error: "invalid range", code: "invalid_range", field: "endsAt" });
      }
      data.endsAt = endsAt;
    }
    const startsAt = data.startsAt ?? current.startsAt;
    const endsAt = data.endsAt ?? current.endsAt;
    if (endsAt <= startsAt) {
      return reply.code(400).send({ error: "invalid range", code: "invalid_range", field: "startsAt" });
    }
    if (data.startsAt !== undefined || data.endsAt !== undefined || data.employeeId !== undefined) {
      const employeeId = data.employeeId !== undefined ? data.employeeId : current.employeeId;
      if (await findConflict({ businessId, employeeId, startsAt, endsAt, excludeId: id })) {
        return reply.code(409).send({ error: "slot taken", code: "slot_taken", field: "startsAt" });
      }
    }
    if ("note" in body) {
      data.note = typeof body.note === "string" ? body.note.trim() || null : null;
    }

    try {
      const appointment = await prisma.appointment.update({ where: { id, businessId }, data });
      await recordActivity({
        businessId, eventType: "appointment.updated", actorType: "user", actorId: req.userId!,
        entityType: "appointment", entityId: appointment.id,
        metadata: await journalMeta(businessId, appointment),
      });
      return { appointment };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "appointment not found" });
      }
      throw e;
    }
  });

  app.delete("/api/businesses/:businessId/appointments/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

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
