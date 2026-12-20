import type { Prisma } from "@prisma/client";
import { prisma } from "../../../db/client.js";
import { addDays, computeFreeSlots, zonedWallToUtc } from "./slots.js";
import { getWorkingIntervals, normalizeConfig, weekdayOf } from "./schedule.js";
import { isMakeServiceable } from "../../templates/auto-service/config.js";
import { findConflict } from "./conflict.js";
import { activeStatusKeys, type BusinessConfig } from "../../templates/index.js";
import { recordActivity } from "./activity.js";
import type { Actor } from "./authorization.js";
import { reject, type ServiceResult } from "./service-result.js";
import { assertSameBusiness, type BusinessContext } from "./tenant-scope.js";

/** Per-employee serialization for conflict-check + write (see createAppointment). */
async function lockEmployeeSlot(tx: Prisma.TransactionClient, employeeId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${employeeId}, 0))`;
}

function optionalId(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

/** null/"" очищает связь; любой другой нестроковый тип — ошибка клиента, а не тихий unassign. */
function isClearableId(raw: unknown): boolean {
  return raw === null || raw === undefined || typeof raw === "string";
}

function parseDate(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw !== "string") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function ctxFor(businessId: string, actor: Actor): BusinessContext {
  return { businessId, userId: actor.id, role: actor.kind };
}

type StatusMeta = { kind: string; isFinal: boolean };

function statusMeta(kind: unknown): StatusMeta {
  const value = kind === "completed" || kind === "cancelled" ? kind : "active";
  return { kind: value, isFinal: value !== "active" };
}

async function loadAllowedStatuses(businessId: string): Promise<Map<string, StatusMeta>> {
  const rows = await prisma.appointmentStatus.findMany({
    where: { businessId },
    select: { key: true, kind: true, isFinal: true },
  });
  if (rows.length > 0) {
    return new Map(rows.map((r) => [r.key, { kind: r.kind, isFinal: r.isFinal }]));
  }
  // Fall back to config.statuses for businesses that haven't migrated
  // their statuses into the AppointmentStatus table yet.
  const config = await loadConfig(businessId, undefined);
  const statuses = (config as { statuses?: { key?: unknown; kind?: unknown }[] } | null)?.statuses;
  const result = new Map<string, StatusMeta>();
  for (const s of statuses ?? []) {
    if (typeof s.key === "string") {
      result.set(s.key, statusMeta(s.kind));
    }
  }
  return result;
}

const DEFAULT_DURATION_MINUTES = 30;

const SCHEDULE_ERRORS = {
  day_off: "business is closed on this day",
  closed_date: "business is closed on this date",
  outside_working_hours: "outside working hours",
} as const;
type ScheduleViolation = keyof typeof SCHEDULE_ERRORS;

/**
 * Wall-clock check in the business timezone; ranges never span midnight
 * (validators reject end <= start). Returns the specific reason so the UI can
 * tell a closed date apart from ordinary out-of-hours times.
 */
function scheduleViolation(config: BusinessConfig, startsAt: Date, endsAt: Date): ScheduleViolation | null {
  const partsOf = (d: Date) => new Intl.DateTimeFormat("en-CA", {
    timeZone: config.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const num = (p: Intl.DateTimeFormatPart[], t: string) =>
    Number(p.find((part) => part.type === t)?.value);
  const dayOf = (p: Intl.DateTimeFormatPart[]) =>
    `${num(p, "year")}-${String(num(p, "month")).padStart(2, "0")}-${String(num(p, "day")).padStart(2, "0")}`;
  const from = partsOf(startsAt);
  const to = partsOf(endsAt);
  const day = dayOf(from);
  if (day !== dayOf(to)) return "outside_working_hours";
  const schedule = config.schedule;
  if (schedule.daysOff.includes(weekdayOf(day))) return "day_off";
  if (schedule.closedDates.some((entry) => entry.date === day)) return "closed_date";
  const minutes = (p: Intl.DateTimeFormatPart[]) => num(p, "hour") * 60 + num(p, "minute");
  const fromMin = minutes(from);
  const toMin = minutes(to);
  const fits = getWorkingIntervals(config, day).some((interval) => {
    const [sh, sm] = interval.start.split(":").map(Number);
    const [eh, em] = interval.end.split(":").map(Number);
    return fromMin >= sh * 60 + sm && toMin <= eh * 60 + em;
  });
  return fits ? null : "outside_working_hours";
}

/** true when the employee is assigned to the service (either one absent = no restriction). */
async function employeeOffersService(businessId: string, employeeId: string | null, serviceId: string | null): Promise<boolean> {
  if (!employeeId || !serviceId) return true;
  const row = await prisma.employeeService.findUnique({
    where: { businessId_employeeId_serviceId: { businessId, employeeId, serviceId } },
  });
  return row !== null;
}

/** Route callers pass the membership config; other callers load it by business. */
async function loadConfig(businessId: string, provided: unknown): Promise<unknown> {
  if (provided !== undefined) return provided;
  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { config: true } });
  return business?.config ?? null;
}

/** Config normalized for schedule checks; null only when the business has no config at all. */
async function loadScheduleConfig(businessId: string, provided: unknown): Promise<BusinessConfig | null> {
  const raw = await loadConfig(businessId, provided);
  return raw ? normalizeConfig(raw as Record<string, unknown>) : null;
}

async function loadIndustry(businessId: string, provided: unknown): Promise<string | null> {
  if (typeof provided === "string" && provided) return provided;
  const row = await prisma.business.findUnique({ where: { id: businessId }, select: { industry: true } });
  return row?.industry ?? null;
}

// Journal display snapshot: names are copied at event time so the journal
// survives deletion of the appointment (and of its contact/employee/service).
export async function journalMeta(
  businessId: string,
  appt: { contactId: string; employeeId: string | null; serviceId: string | null; status: string },
  client: Pick<typeof prisma, "contact" | "employee" | "service"> = prisma,
): Promise<Record<string, unknown>> {
  try {
    const [contact, employee, service] = await Promise.all([
      appt.contactId
        ? client.contact.findFirst({ where: { id: appt.contactId, businessId }, select: { name: true } })
        : null,
      appt.employeeId
        ? client.employee.findFirst({ where: { id: appt.employeeId, businessId }, select: { name: true } })
        : null,
      appt.serviceId
        ? client.service.findFirst({ where: { id: appt.serviceId, businessId }, select: { name: true } })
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

type AppointmentRow = Awaited<ReturnType<typeof prisma.appointment.create>>;

/** Shared create used by the HTTP route and the agent tool executor. */
export async function createAppointment(input: {
  businessId: string;
  actor: Actor;
  source?: string;
  contactId?: unknown;
  employeeId?: unknown;
  serviceId?: unknown;
  vehicleId?: unknown;
  status?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  note?: unknown;
  config?: unknown;
  industry?: unknown;
}, tx?: Prisma.TransactionClient): Promise<ServiceResult<AppointmentRow>> {
  const { businessId, actor } = input;
  const db = tx ?? prisma;
  const ctx = ctxFor(businessId, actor);

  const contactId = typeof input.contactId === "string" ? input.contactId.trim() : "";
  if (!contactId) {
    return reject(400, "contactId is required", undefined, "contactId");
  }
  if (!await assertSameBusiness(ctx, "contact", contactId)) {
    return reject(404, "contact not found", "contact_not_found", "contactId");
  }

  const employeeId = optionalId(input.employeeId);
  if (employeeId === undefined) {
    return reject(400, "invalid employeeId", undefined, "employeeId");
  }
  const serviceId = optionalId(input.serviceId);
  if (serviceId === undefined) {
    return reject(400, "invalid serviceId", undefined, "serviceId");
  }
  const vehicleId = optionalId(input.vehicleId);
  if (vehicleId === undefined) {
    return reject(400, "invalid vehicleId", undefined, "vehicleId");
  }
  if (employeeId && !await assertSameBusiness(ctx, "employee", employeeId)) {
    return reject(404, "employee not found", "employee_not_found", "employeeId");
  }
  let serviceDurationMinutes: number | null = null;
  if (serviceId) {
    const service = await prisma.service.findFirst({ where: { id: serviceId, businessId } });
    if (!service) {
      return reject(404, "service not found", "service_not_found", "serviceId");
    }
    serviceDurationMinutes = service.durationMinutes;
  }
  if (vehicleId && !await assertSameBusiness(ctx, "vehicle", vehicleId)) {
    return reject(404, "vehicle not found", "vehicle_not_found", "vehicleId");
  }

  const industry = await loadIndustry(businessId, input.industry);
  if (industry === "auto_service") {
    if (!vehicleId) {
      return reject(400, "vehicleId is required for auto service", "vehicle_required", "vehicleId");
    }
    if (!serviceId) {
      return reject(400, "serviceId is required for auto service", "service_required", "serviceId");
    }
  }

  let vehicleRow: { contactId: string; make: string } | null = null;
  if (contactId && vehicleId) {
    vehicleRow = await prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { contactId: true, make: true } });
    if (vehicleRow?.contactId !== contactId) {
      return reject(400, "vehicle does not belong to contact", "vehicle_contact_mismatch", "vehicleId");
    }
  }

  const status = typeof input.status === "string" ? input.status : "";
  const allowedStatuses = await loadAllowedStatuses(businessId);
  if (!allowedStatuses.has(status)) {
    return reject(400, "invalid status", "invalid_status", "status");
  }
  if (allowedStatuses.get(status)!.isFinal) {
    return reject(400, "cannot create appointment in final status", "status_transition_not_allowed", "status");
  }

  const startsAt = parseDate(input.startsAt);
  const hasEndsAt = input.endsAt !== undefined && input.endsAt !== null && input.endsAt !== "";
  const endsAt = hasEndsAt
    ? parseDate(input.endsAt)
    : startsAt
      ? new Date(startsAt.getTime() + (serviceDurationMinutes || DEFAULT_DURATION_MINUTES) * 60_000)
      : null;
  if (!startsAt || !endsAt || endsAt <= startsAt) {
    return reject(400, "invalid range", "invalid_range", "startsAt");
  }
  const cfg = await loadScheduleConfig(businessId, input.config);
  if (industry === "auto_service" && vehicleRow && !isMakeServiceable(cfg, vehicleRow.make)) {
    return reject(400, "vehicle make is not serviced", "vehicle_make_not_serviceable", "vehicleId");
  }
  if (cfg) {
    const violation = scheduleViolation(cfg, startsAt, endsAt);
    if (violation) {
      return reject(400, SCHEDULE_ERRORS[violation], violation, "startsAt");
    }
  }
  if (!await employeeOffersService(businessId, employeeId ?? null, serviceId ?? null)) {
    return reject(400, "employee does not provide this service", "employee_not_eligible", "employeeId");
  }

  const note = typeof input.note === "string" ? input.note.trim() || null : null;
  const persist = async (client: Prisma.TransactionClient): Promise<ServiceResult<AppointmentRow>> => {
    if (await findConflict({ businessId, employeeId, startsAt, endsAt }, client)) {
      return reject(409, "slot taken", "slot_taken", "startsAt");
    }
    const appointment = await client.appointment.create({
      data: {
        businessId, contactId, employeeId, serviceId, vehicleId, status,
        startsAt, endsAt, source: input.source ?? "manual", note,
      },
    });
    await recordActivity({
      businessId, eventType: "appointment.created", actorType: actor.kind, actorId: actor.id,
      entityType: "appointment", entityId: appointment.id,
      metadata: await journalMeta(businessId, appointment, client),
    }, client);
    return { ok: true as const, value: appointment };
  };
  // Serialize check+insert per employee: without the lock, concurrent
  // creates (double-click, owner + agent) both pass findConflict and
  // double-book the same slot. The lock is taken before the check reads,
  // and the check reads committed state, so the second writer sees the
  // first writer's row once the first transaction commits.
  if (employeeId) {
    if (tx) {
      await lockEmployeeSlot(tx, employeeId);
      return persist(tx);
    }
    return prisma.$transaction(async (txc) => {
      await lockEmployeeSlot(txc, employeeId);
      return persist(txc);
    }, { timeout: 30_000, maxWait: 30_000 });
  }
  return persist(db);
}

/** Shared update used by the HTTP route (raw field presence) and the agent reschedule tool. */
export async function updateAppointment(input: {
  businessId: string;
  actor: Actor;
  id: string;
  fields: Record<string, unknown>;
  config?: unknown;
  industry?: unknown;
}, tx?: Prisma.TransactionClient): Promise<ServiceResult<AppointmentRow>> {
  const { businessId, actor, id, fields: body } = input;
  const db = tx ?? prisma;
  const ctx = ctxFor(businessId, actor);

  const current = await prisma.appointment.findUnique({ where: { id, businessId } });
  if (!current) {
    return reject(404, "appointment not found");
  }

  const data: {
    contactId?: string; employeeId?: string | null; serviceId?: string | null;
    vehicleId?: string | null; status?: string; startsAt?: Date; endsAt?: Date;
    note?: string | null; cancelledAt?: Date | null; completedAt?: Date | null;
  } = {};
  let reopening = false;
  if ("contactId" in body) {
    const contactId = typeof body.contactId === "string" ? body.contactId.trim() : "";
    if (!contactId) {
      return reject(400, "contactId is required", undefined, "contactId");
    }
    if (!await assertSameBusiness(ctx, "contact", contactId)) {
      return reject(404, "contact not found", "contact_not_found", "contactId");
    }
    data.contactId = contactId;
  }
  if ("employeeId" in body) {
    if (!isClearableId(body.employeeId)) {
      return reject(400, "invalid employeeId", undefined, "employeeId");
    }
    // empty string means unassigned: findConflict(null) skips the count instead of counting all employees
    const employeeId = optionalId(body.employeeId);
    if (employeeId === undefined) {
      data.employeeId = null;
    } else if (employeeId && !await assertSameBusiness(ctx, "employee", employeeId)) {
      return reject(404, "employee not found", "employee_not_found", "employeeId");
    } else {
      data.employeeId = employeeId;
    }
  }
  if ("serviceId" in body) {
    if (!isClearableId(body.serviceId)) {
      return reject(400, "invalid serviceId", undefined, "serviceId");
    }
    const serviceId = optionalId(body.serviceId);
    if (serviceId === undefined) {
      data.serviceId = null;
    } else if (serviceId && !await assertSameBusiness(ctx, "service", serviceId)) {
      return reject(404, "service not found", "service_not_found", "serviceId");
    } else {
      data.serviceId = serviceId;
    }
  }
  if ("vehicleId" in body) {
    if (!isClearableId(body.vehicleId)) {
      return reject(400, "invalid vehicleId", undefined, "vehicleId");
    }
    const vehicleId = optionalId(body.vehicleId);
    if (vehicleId === undefined) {
      data.vehicleId = null;
    } else if (vehicleId && !await assertSameBusiness(ctx, "vehicle", vehicleId)) {
      return reject(404, "vehicle not found", "vehicle_not_found", "vehicleId");
    } else {
      data.vehicleId = vehicleId;
    }
  }

  const effectiveContactId = data.contactId ?? current.contactId;
  const effectiveVehicleId = data.vehicleId ?? current.vehicleId;
  let effectiveVehicleMake: string | null = null;
  if (effectiveContactId && effectiveVehicleId) {
    const vehicle = await prisma.vehicle.findUnique({ where: { id: effectiveVehicleId }, select: { contactId: true, make: true } });
    effectiveVehicleMake = vehicle?.make ?? null;
    if (vehicle?.contactId !== effectiveContactId) {
      return reject(400, "vehicle does not belong to contact", "vehicle_contact_mismatch", "vehicleId");
    }
  }

  const industry = await loadIndustry(businessId, input.industry);
  if (industry === "auto_service" && ("vehicleId" in body || "serviceId" in body || "contactId" in body)) {
    const effectiveServiceId = data.serviceId !== undefined ? data.serviceId : current.serviceId;
    if (!effectiveVehicleId) {
      return reject(400, "vehicleId is required for auto service", "vehicle_required", "vehicleId");
    }
    if (!effectiveServiceId) {
      return reject(400, "serviceId is required for auto service", "service_required", "serviceId");
    }
    const cfg = await loadScheduleConfig(businessId, input.config);
    if (cfg && !isMakeServiceable(cfg, effectiveVehicleMake)) {
      return reject(400, "vehicle make is not serviced", "vehicle_make_not_serviceable", "vehicleId");
    }
  }

  if ("status" in body) {
    const status = typeof body.status === "string" ? body.status : "";
    const allowedStatuses = await loadAllowedStatuses(businessId);
    const target = allowedStatuses.get(status);
    if (!target) {
      return reject(400, "invalid status", "invalid_status", "status");
    }
    const currentMeta = allowedStatuses.get(current.status);
    const now = new Date();
    const changing = status !== current.status;
    if (changing && currentMeta?.isFinal) {
      // A final status is locked, except a cancellation made before the slot:
      // it may be reopened while the appointment has not started yet.
      const canReopen = currentMeta.kind === "cancelled" && !target.isFinal && now < current.startsAt;
      if (!canReopen) {
        return reject(400, "status transition not allowed", "status_transition_not_allowed", "status");
      }
      reopening = true;
    }
    // The visit outcome cannot be recorded before the visit starts.
    if (changing && target.kind === "completed" && now < current.startsAt) {
      return reject(400, "cannot complete before the appointment starts", "status_not_started", "status");
    }
    if (changing) {
      if (target.kind === "completed") {
        data.completedAt = now;
        data.cancelledAt = null;
      } else if (target.kind === "cancelled") {
        data.cancelledAt = now;
        data.completedAt = null;
      } else {
        data.cancelledAt = null;
        data.completedAt = null;
      }
    }
    data.status = status;
  }
  if ("startsAt" in body) {
    const startsAt = parseDate(body.startsAt);
    if (!startsAt) {
      return reject(400, "invalid range", "invalid_range", "startsAt");
    }
    data.startsAt = startsAt;
  }
  if ("endsAt" in body) {
    const endsAt = parseDate(body.endsAt);
    if (!endsAt) {
      return reject(400, "invalid range", "invalid_range", "endsAt");
    }
    data.endsAt = endsAt;
  }
  // Moving only the start keeps the booked duration.
  if (data.startsAt !== undefined && data.endsAt === undefined) {
    data.endsAt = new Date(data.startsAt.getTime() + (current.endsAt.getTime() - current.startsAt.getTime()));
  }
  const startsAt = data.startsAt ?? current.startsAt;
  const endsAt = data.endsAt ?? current.endsAt;
  if (endsAt <= startsAt) {
    return reject(400, "invalid range", "invalid_range", "startsAt");
  }
  // Only a time change is gated: a status/note-only update must keep working on
  // appointments that were booked before this rule existed.
  if (data.startsAt !== undefined || data.endsAt !== undefined) {
    const cfg = await loadScheduleConfig(businessId, input.config);
    if (cfg) {
      const violation = scheduleViolation(cfg, startsAt, endsAt);
      if (violation) {
        return reject(400, SCHEDULE_ERRORS[violation], violation, "startsAt");
      }
    }
  }
  if (data.employeeId !== undefined || data.serviceId !== undefined) {
    const pairEmployee = data.employeeId !== undefined ? data.employeeId : current.employeeId;
    const pairService = data.serviceId !== undefined ? data.serviceId : current.serviceId;
    if (!await employeeOffersService(businessId, pairEmployee ?? null, pairService ?? null)) {
      return reject(400, "employee does not provide this service", "employee_not_eligible", "employeeId");
    }
  }
  if ("note" in body) {
    data.note = typeof body.note === "string" ? body.note.trim() || null : null;
  }

  const needsConflictCheck =
    data.startsAt !== undefined || data.endsAt !== undefined || data.employeeId !== undefined || reopening;
  const effectiveEmployeeId = data.employeeId !== undefined ? data.employeeId : current.employeeId;
  const persist = async (client: Prisma.TransactionClient): Promise<ServiceResult<AppointmentRow>> => {
    if (
      needsConflictCheck &&
      (await findConflict({ businessId, employeeId: effectiveEmployeeId, startsAt, endsAt, excludeId: id }, client))
    ) {
      return reject(409, "slot taken", "slot_taken", "startsAt");
    }
    try {
      const appointment = await client.appointment.update({ where: { id, businessId }, data });
      await recordActivity({
        businessId, eventType: "appointment.updated", actorType: actor.kind, actorId: actor.id,
        entityType: "appointment", entityId: appointment.id,
        metadata: await journalMeta(businessId, appointment, client),
      }, client);
      return { ok: true as const, value: appointment };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reject(404, "appointment not found");
      }
      throw e;
    }
  };
  // Same serialization as createAppointment: lock the effective employee
  // before the conflict check so concurrent reschedules can't double-book.
  if (needsConflictCheck && effectiveEmployeeId) {
    if (tx) {
      await lockEmployeeSlot(tx, effectiveEmployeeId);
      return persist(tx);
    }
    return prisma.$transaction(async (txc) => {
      await lockEmployeeSlot(txc, effectiveEmployeeId);
      return persist(txc);
    }, { timeout: 30_000, maxWait: 30_000 });
  }
  return persist(db);
}

/** Agent cancellation: keeps the row with a cancelled status (the HTTP DELETE removes it). */
export async function cancelAppointment(input: {
  businessId: string;
  actor: Actor;
  id: string;
}, tx?: Prisma.TransactionClient): Promise<ServiceResult<AppointmentRow>> {
  const { businessId, actor, id } = input;
  const db = tx ?? prisma;
  const current = await prisma.appointment.findUnique({ where: { id, businessId } });
  if (!current) {
    return reject(404, "appointment not found");
  }
  const cancelled = await prisma.appointmentStatus.findFirst({
    where: { businessId, kind: "cancelled" },
    select: { key: true },
  });
  let cancelledKey = cancelled?.key;
  if (!cancelledKey) {
    // Fall back to config.statuses for businesses whose catalog was not yet seeded
    const config = (await loadConfig(businessId, undefined)) as BusinessConfig | null;
    const cancelledStatus = config?.statuses?.find((s) => s.kind === "cancelled");
    cancelledKey = cancelledStatus?.key;
  }
  if (!cancelledKey) {
    return reject(400, "no cancelled status configured for this business", "no_cancelled_status", "status");
  }
  try {
    const appointment = await db.appointment.update({
      where: { id, businessId }, data: { status: cancelledKey, cancelledAt: new Date() },
    });
    await recordActivity({
      businessId, eventType: "appointment.cancelled", actorType: actor.kind, actorId: actor.id,
      entityType: "appointment", entityId: appointment.id,
      metadata: await journalMeta(businessId, appointment),
    }, tx);
    return { ok: true, value: appointment };
  } catch (e) {
    if ((e as { code?: string }).code === "P2025") {
      return reject(404, "appointment not found");
    }
    throw e;
  }
}

/** Shared free-slot computation used by the HTTP route and the agent list_slots tool. */
export async function listFreeSlots(input: {
  businessId: string;
  day?: unknown;
  employeeId?: unknown;
  serviceId?: unknown;
  config?: unknown;
  now?: Date;
}): Promise<ServiceResult<Awaited<ReturnType<typeof computeFreeSlots>>>> {
  const { businessId } = input;
  const day = typeof input.day === "string" ? input.day : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    return reject(400, "invalid day", "invalid_day", "day");
  }
  // No employee = business-hours grid with no conflict filtering (an unassigned
  // booking never conflicts with anyone, so nothing is subtracted).
  const employeeId = typeof input.employeeId === "string" ? input.employeeId.trim() : "";

  const config = (await loadScheduleConfig(businessId, input.config)) as BusinessConfig;
  const serviceId = optionalId(input.serviceId);
  if (serviceId === undefined) {
    return reject(400, "invalid serviceId", undefined, "serviceId");
  }
  let durationMinutes = 30;
  if (serviceId) {
    const service = await prisma.service.findFirst({ where: { id: serviceId, businessId } });
    if (!service) {
      return reject(404, "service not found", "service_not_found", "serviceId");
    }
    durationMinutes = service.durationMinutes;
  }

  const busy = employeeId
    ? await prisma.appointment.findMany({
        where: {
          businessId, employeeId,
          status: { in: activeStatusKeys(config) },
          startsAt: {
            gte: zonedWallToUtc(day, "00:00", config.timezone),
            lt: zonedWallToUtc(addDays(day, 1), "00:00", config.timezone),
          },
        },
      })
    : [];
  // Slots that already started (or belong to a past day) are not bookable.
  const now = input.now ?? new Date();
  const slots = computeFreeSlots({
    day,
    workingHours: getWorkingIntervals(config, day),
    busy,
    durationMinutes,
    timeZone: config.timezone,
  }).filter((slot) => new Date(slot.startsAt).getTime() > now.getTime());
  return { ok: true, value: slots };
}
