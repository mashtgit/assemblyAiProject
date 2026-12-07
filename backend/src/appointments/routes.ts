import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../auth/middleware.js";
import type { Config } from "../config.js";
import { activeStatusKeys, type BusinessConfig, type Weekday } from "../crm/templates/index.js";
import { requireMembership } from "../crm/services/membership.js";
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
    const contact = await prisma.contact.findFirst({ where: { id: contactId, businessId } });
    if (!contact) {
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
    if (employeeId && !await prisma.employee.findFirst({ where: { id: employeeId, businessId } })) {
      return reply.code(404).send({ error: "employee not found", code: "employee_not_found", field: "employeeId" });
    }
    if (serviceId && !await prisma.service.findFirst({ where: { id: serviceId, businessId } })) {
      return reply.code(404).send({ error: "service not found", code: "service_not_found", field: "serviceId" });
    }
    if (vehicleId && !await prisma.vehicle.findFirst({ where: { id: vehicleId, businessId } })) {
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
};
