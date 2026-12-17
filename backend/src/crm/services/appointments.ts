import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/client.js";
import { addDays, computeFreeSlots, zonedWallToUtc } from "./slots.js";
import { findConflict } from "./conflict.js";
import { activeStatusKeys, type BusinessConfig, type Weekday } from "../templates/index.js";
import { recordActivity } from "./activity.js";
import type { Actor } from "./authorization.js";
import { reject, type ServiceResult } from "./service-result.js";
import { assertSameBusiness, type BusinessContext } from "./tenant-scope.js";

const weekdayByLabel: Record<string, Weekday> = {
  Sun: "sun", Mon: "mon", Tue: "tue", Wed: "wed",
  Thu: "thu", Fri: "fri", Sat: "sat",
};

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

async function loadAllowedStatuses(businessId: string): Promise<Map<string, boolean>> {
  const rows = await prisma.appointmentStatus.findMany({
    where: { businessId },
    select: { key: true, isFinal: true },
  });
  if (rows.length > 0) {
    return new Map(rows.map((r) => [r.key, r.isFinal]));
  }
  // Fall back to config.statuses for businesses that haven't migrated
  // their statuses into the AppointmentStatus table yet.
  const config = await loadConfig(businessId, undefined);
  const statuses = (config as { statuses?: { key?: unknown; kind?: unknown }[] } | null)?.statuses;
  const result = new Map<string, boolean>();
  for (const s of statuses ?? []) {
    if (typeof s.key === "string") {
      result.set(s.key, s.kind === "completed" || s.kind === "cancelled");
    }
  }
  return result;
}

/** Wall-clock check in the business timezone; ranges never span midnight (validators reject end <= start). */
function withinWorkingHours(config: BusinessConfig, startsAt: Date, endsAt: Date): boolean {
  const partsOf = (d: Date) => new Intl.DateTimeFormat("en-CA", {
    timeZone: config.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d);
  const num = (p: Intl.DateTimeFormatPart[], t: string) =>
    Number(p.find((part) => part.type === t)?.value);
  const dayOf = (p: Intl.DateTimeFormatPart[]) =>
    `${num(p, "year")}-${num(p, "month")}-${num(p, "day")}`;
  const from = partsOf(startsAt);
  const to = partsOf(endsAt);
  if (dayOf(from) !== dayOf(to)) return false;
  const minutes = (p: Intl.DateTimeFormatPart[]) => num(p, "hour") * 60 + num(p, "minute");
  const fromMin = minutes(from);
  const toMin = minutes(to);
  const label = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: config.timezone })
    .format(startsAt);
  const ranges = config.workingHours[weekdayByLabel[label] ?? "mon"] ?? [];
  return ranges.some((range) => {
    const [sh, sm] = range.start.split(":").map(Number);
    const [eh, em] = range.end.split(":").map(Number);
    return fromMin >= sh * 60 + sm && toMin <= eh * 60 + em;
  });
}

/** Route callers pass the membership config; other callers load it by business. */
async function loadConfig(businessId: string, provided: unknown): Promise<unknown> {
  if (provided !== undefined) return provided;
  const business = await prisma.business.findUnique({ where: { id: businessId }, select: { config: true } });
  return business?.config ?? null;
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
  if (serviceId && !await assertSameBusiness(ctx, "service", serviceId)) {
    return reject(404, "service not found", "service_not_found", "serviceId");
  }
  if (vehicleId && !await assertSameBusiness(ctx, "vehicle", vehicleId)) {
    return reject(404, "vehicle not found", "vehicle_not_found", "vehicleId");
  }

  if (contactId && vehicleId) {
    const vehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
    if (vehicle?.contactId !== contactId) {
      return reject(400, "vehicle does not belong to contact", "vehicle_contact_mismatch", "vehicleId");
    }
  }

  const status = typeof input.status === "string" ? input.status : "";
  const allowedStatuses = await loadAllowedStatuses(businessId);
  if (!allowedStatuses.has(status)) {
    return reject(400, "invalid status", "invalid_status", "status");
  }
  if (allowedStatuses.get(status)) {
    return reject(400, "cannot create appointment in final status", "status_transition_not_allowed", "status");
  }

  const startsAt = parseDate(input.startsAt);
  const endsAt = parseDate(input.endsAt);
  if (!startsAt || !endsAt || endsAt <= startsAt) {
    return reject(400, "invalid range", "invalid_range", "startsAt");
  }
  const cfg = (await loadConfig(businessId, input.config)) as BusinessConfig | null;
  if (cfg?.workingHours && !withinWorkingHours(cfg, startsAt, endsAt)) {
    return reject(400, "outside working hours", "outside_working_hours", "startsAt");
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
    note?: string | null;
  } = {};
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
  if (effectiveContactId && effectiveVehicleId) {
    const vehicle = await prisma.vehicle.findUnique({ where: { id: effectiveVehicleId } });
    if (vehicle?.contactId !== effectiveContactId) {
      return reject(400, "vehicle does not belong to contact", "vehicle_contact_mismatch", "vehicleId");
    }
  }

  if ("status" in body) {
    const status = typeof body.status === "string" ? body.status : "";
    const allowedStatuses = await loadAllowedStatuses(businessId);
    if (!allowedStatuses.has(status)) {
      return reject(400, "invalid status", "invalid_status", "status");
    }
    // Cannot transition away from a final status.
    if (allowedStatuses.get(current.status) && status !== current.status) {
      return reject(400, "status transition not allowed", "status_transition_not_allowed", "status");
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
  const startsAt = data.startsAt ?? current.startsAt;
  const endsAt = data.endsAt ?? current.endsAt;
  if (endsAt <= startsAt) {
    return reject(400, "invalid range", "invalid_range", "startsAt");
  }
  // Only a time change is gated: a status/note-only update must keep working on
  // appointments that were booked before this rule existed.
  if (data.startsAt !== undefined || data.endsAt !== undefined) {
    const cfg = await loadConfig(businessId, input.config) as BusinessConfig | null;
    if (cfg?.workingHours && !withinWorkingHours(cfg, startsAt, endsAt)) {
      return reject(400, "outside working hours", "outside_working_hours", "startsAt");
    }
  }
  if ("note" in body) {
    data.note = typeof body.note === "string" ? body.note.trim() || null : null;
  }

  const needsConflictCheck =
    data.startsAt !== undefined || data.endsAt !== undefined || data.employeeId !== undefined;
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
      where: { id, businessId }, data: { status: cancelledKey },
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
}): Promise<ServiceResult<Awaited<ReturnType<typeof computeFreeSlots>>>> {
  const { businessId } = input;
  const day = typeof input.day === "string" ? input.day : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    return reject(400, "invalid day", "invalid_day", "day");
  }
  const employeeId = typeof input.employeeId === "string" ? input.employeeId.trim() : "";
  if (!employeeId) {
    return reject(400, "employeeId is required", "employee_required", "employeeId");
  }

  const config = (await loadConfig(businessId, input.config)) as BusinessConfig;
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
  return { ok: true, value: slots };
}
