import type { Prisma } from "@prisma/client";
import { prisma } from "../../../../db/client.js";
import { recordActivity, sanitize } from "../../services/activity.js";
import type { Actor } from "../../services/authorization.js";
import {
  createAppointment,
  cancelAppointment,
  listFreeSlots,
  updateAppointment,
} from "../../services/appointments.js";
import { createContact, updateContact } from "../../services/contacts.js";
import { isMakeServiceable } from "../../../templates/auto-service/config.js";
import { IdempotencyConflictError, withIdempotency } from "../../services/idempotency.js";
import { getWorkingIntervals, normalizeConfig, weekdayOf } from "../../services/schedule.js";
import { isLocalDate } from "../../settings/validators.js";
import type { ServiceError } from "../../services/service-result.js";
import { ModuleAccessDenied, requireModuleAccess } from "../../services/policy.js";
import { CRM_TOOL_ACTIONS, CRM_TOOL_MODULES, isCrmTool, type CrmToolName } from "./registry.js";

export type AgentRuntimeContext = {
  agentId: string;
  businessId: string;
  callId: string;
  correlationId: string;
  principal: Actor; // kind: "agent"
};

export type CrmToolResult = { ok: boolean; data?: unknown; error?: string; idempotent?: boolean };

function deny(error: string): CrmToolResult {
  return { ok: false, error };
}

function serviceDeny(error: ServiceError): CrmToolResult {
  return deny(error.code ?? error.error);
}

function parseDateInput(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw !== "string") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function strOrNull(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function parseText(raw: unknown, maxLength: number): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value.length >= 1 && value.length <= maxLength ? value : null;
}

// shortcut: get_business_hours range answers are capped at 62 days; raise the cap if callers need longer spans.
const MAX_HOURS_RANGE_DAYS = 62;

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function localDateIn(now: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * Dedupe wrapper for mutating tools: with a key, the shared service runs at
 * most once per (principal, action, key, payload); a replay returns the
 * stored result with `idempotent: true`. Without a key the call is unchanged.
 * Identity/scope pre-checks stay outside and re-run against current state.
 */
async function withKey(
  ctx: AgentRuntimeContext,
  action: string,
  key: string | undefined,
  input: Record<string, unknown>,
  exec: (tx?: Prisma.TransactionClient) => Promise<CrmToolResult>,
): Promise<CrmToolResult> {
  if (!key) return exec();
  try {
    const { outcome, idempotent } = await withIdempotency(ctx, action, key, input, (tx) => exec(tx));
    return idempotent ? { ...outcome, idempotent: true } : outcome;
  } catch (e) {
    if (e instanceof IdempotencyConflictError) return deny("idempotency_conflict");
    throw e;
  }
}

/**
 * Executes one LLM-requested CRM tool under the trusted runtime context.
 * Order: known tool -> no foreign scope in the input -> agent active and bound
 * to this exact business -> AgentPermission grant for this tool -> module gate
 * (compatibility/plan/activation) -> same-business record checks -> shared
 * service. Every outcome is written to AgentToolExecution (best-effort).
 */
export async function executeCrmTool(
  ctx: AgentRuntimeContext,
  call: { tool: CrmToolName; input: Record<string, unknown>; idempotencyKey?: string },
): Promise<CrmToolResult> {
  const toolName = String(call.tool ?? "");
  const input: Record<string, unknown> =
    call.input && typeof call.input === "object" && !Array.isArray(call.input) ? call.input : {};

  let result: CrmToolResult;
  try {
    result = await dispatch(ctx, toolName, input, call.idempotencyKey);
  } catch {
    result = deny("error");
  }

  try {
    await prisma.agentToolExecution.create({
      data: {
        businessId: ctx.businessId,
        agentId: ctx.agentId,
        callId: ctx.callId || null,
        toolName,
        correlationId: ctx.correlationId,
        inputSummary: sanitize(input) as Prisma.InputJsonObject | undefined,
        resultSummary: result.ok
          ? (sanitize(
              result.data && typeof result.data === "object" && !Array.isArray(result.data)
                ? (result.data as Record<string, unknown>)
                : { value: result.data ?? null },
            ) as Prisma.InputJsonObject | undefined)
          : undefined,
        status: result.ok ? "ok" : result.error === "error" ? "error" : "denied",
        errorClass: result.ok ? null : result.error ?? "error",
      },
    });
  } catch {
    // best-effort audit: a logging failure must not break the tool result
  }
  return result;
}

async function dispatch(
  ctx: AgentRuntimeContext,
  toolName: string,
  input: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<CrmToolResult> {
  if (!isCrmTool(toolName)) return deny("unknown_tool");
  const tool: CrmToolName = toolName;

  if (input.businessId !== undefined && input.businessId !== ctx.businessId) {
    return deny("foreign_scope");
  }

  const agent = await prisma.agent.findUnique({ where: { id: ctx.agentId } });
  if (!agent || agent.status !== "active") return deny("agent_not_active");
  if (agent.businessId !== ctx.businessId) return deny("agent_not_bound");

  const grant = await prisma.agentPermission.findUnique({
    where: { agentId_action: { agentId: ctx.agentId, action: tool } },
  });
  if (!grant) return deny("not_granted");

  const moduleKey = CRM_TOOL_MODULES[tool];
  if (moduleKey) {
    try {
      await requireModuleAccess(
        { businessId: ctx.businessId, userId: agent.userId, role: "agent" },
        ctx.principal,
        moduleKey,
        CRM_TOOL_ACTIONS[tool],
        // The PermissionProvider slot has no tool name; the exact-tool grant
        // above is the permission, rechecked here for this tool only.
        async (actor) => {
          if (actor.kind !== "agent") return false;
          const row = await prisma.agentPermission.findUnique({
            where: { agentId_action: { agentId: actor.id, action: tool } },
          });
          return row !== null;
        },
      );
    } catch (e) {
      if (e instanceof ModuleAccessDenied) return deny(`module_denied:${e.reason}`);
      throw e;
    }
  }

  const { businessId, actor } = { businessId: ctx.businessId, actor: ctx.principal };

  switch (tool) {
    case "get_business": {
      const business = await prisma.business.findUnique({ where: { id: businessId } });
      if (!business) return deny("not_found");
      const makes = (business.config as { makes?: unknown } | null)?.makes;
      return {
        ok: true,
        data: {
          business: {
            id: business.id, name: business.name, industry: business.industry,
            makes: Array.isArray(makes) ? makes : [],
          },
        },
      };
    }

    case "get_business_hours": {
      const business = await prisma.business.findUnique({ where: { id: businessId } });
      if (!business) return deny("not_found");
      const config = normalizeConfig(business.config as Record<string, unknown>);
      const date = strOrNull(input.date);
      const from = strOrNull(input.from);
      const to = strOrNull(input.to);
      let dates: string[];
      if (date) {
        if (!isLocalDate(date)) return deny("invalid_date");
        dates = [date];
      } else if (from || to) {
        if (!isLocalDate(from) || !isLocalDate(to) || to < from) return deny("invalid_date");
        dates = [];
        for (let day = from; day <= to; day = addDays(day, 1)) {
          if (dates.length >= MAX_HOURS_RANGE_DAYS) return deny("invalid_range");
          dates.push(day);
        }
      } else {
        const start = localDateIn(new Date(), config.timezone);
        dates = Array.from({ length: 7 }, (_, index) => addDays(start, index));
      }
      return {
        ok: true,
        data: {
          timezone: config.timezone,
          days: dates.map((day) => {
            const intervals = getWorkingIntervals(config, day);
            return { date: day, weekday: weekdayOf(day), closed: intervals.length === 0, intervals };
          }),
        },
      };
    }

    case "list_contacts": {
      const q = typeof input.q === "string" ? input.q.trim() : "";
      const contacts = await prisma.contact.findMany({
        where: q
          ? {
              businessId,
              OR: [
                { name: { contains: q, mode: "insensitive" } },
                { phone: { contains: q, mode: "insensitive" } },
              ],
            }
          : { businessId },
        take: 100,
        orderBy: { createdAt: "desc" },
      });
      return { ok: true, data: { contacts } };
    }

    case "create_contact": {
      return withKey(ctx, tool, idempotencyKey, input, async (tx) => {
        const created = await createContact({
          businessId, actor, firstName: input.firstName, lastName: input.lastName,
          phone: input.phone, note: input.note ?? null,
        }, tx);
        if (!created.ok) return serviceDeny(created.error);
        return { ok: true, data: { contact: created.value } };
      });
    }

    case "update_contact": {
      const id = strOrNull(input.contactId ?? input.id);
      if (!id) return deny("not_found");
      return withKey(ctx, tool, idempotencyKey, input, async (tx) => {
        const updated = await updateContact({
          businessId, actor, id,
          firstName: input.firstName, lastName: input.lastName, phone: input.phone, note: input.note,
        }, tx);
        if (!updated.ok) return serviceDeny(updated.error);
        return { ok: true, data: { contact: updated.value } };
      });
    }

    case "list_services": {
      const services = await prisma.service.findMany({
        where: { businessId },
        take: 100,
        orderBy: { createdAt: "desc" },
      });
      return { ok: true, data: { services } };
    }

    case "list_employees": {
      const employees = await prisma.employee.findMany({
        where: { businessId },
        select: { id: true, name: true, services: { select: { serviceId: true } } },
        take: 100,
      });
      return {
        ok: true,
        data: {
          employees: employees.map(({ services, ...e }) => ({
            ...e,
            available: services.length > 0,
            serviceIds: services.map((s) => s.serviceId),
          })),
        },
      };
    }

    case "list_slots": {
      const slots = await listFreeSlots({
        businessId, day: input.day, employeeId: input.employeeId, serviceId: input.serviceId,
      });
      if (!slots.ok) return serviceDeny(slots.error);
      return { ok: true, data: { slots: slots.value } };
    }

    case "create_appointment": {
      const contactId = strOrNull(input.contactId);
      const contact = contactId
        ? await prisma.contact.findFirst({ where: { id: contactId, businessId } })
        : null;
      if (!contact) return deny("not_found");

      const serviceId = strOrNull(input.serviceId);
      const service = serviceId
        ? await prisma.service.findFirst({ where: { id: serviceId, businessId } })
        : null;
      if (serviceId && !service) return deny("not_found");

      const startsAt = parseDateInput(input.startsAt);
      if (!startsAt) return deny("invalid_range");
      let endsAt = parseDateInput(input.endsAt);
      if (input.endsAt !== undefined && !endsAt) return deny("invalid_range");
      endsAt ??= new Date(startsAt.getTime() + (service?.durationMinutes ?? 30) * 60_000);

      return withKey(ctx, tool, idempotencyKey, input, async (tx) => {
        const created = await createAppointment({
          businessId, actor, source: "agent",
          body: {
            contactId,
            employeeId: strOrNull(input.employeeId),
            serviceId,
            vehicleId: strOrNull(input.vehicleId),
            status: typeof input.status === "string" && input.status ? input.status : "booked",
            startsAt, endsAt,
            note: typeof input.note === "string" ? input.note : null,
          },
        }, tx);
        if (!created.ok) return serviceDeny(created.error);
        return { ok: true, data: { appointment: created.value } };
      });
    }

    case "reschedule_appointment": {
      const appointmentId = strOrNull(input.appointmentId);
      const current = appointmentId
        ? await prisma.appointment.findFirst({ where: { id: appointmentId, businessId } })
        : null;
      if (!current) return deny("not_found");

      const startsAt = parseDateInput(input.startsAt);
      if (!startsAt) return deny("invalid_range");
      let endsAt = parseDateInput(input.endsAt);
      if (input.endsAt !== undefined && !endsAt) return deny("invalid_range");
      endsAt ??= new Date(startsAt.getTime() + (current.endsAt.getTime() - current.startsAt.getTime()));

      return withKey(ctx, tool, idempotencyKey, input, async (tx) => {
        const updated = await updateAppointment({
          businessId, actor, id: appointmentId!,
          body: { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
        }, tx);
        if (!updated.ok) return serviceDeny(updated.error);
        return { ok: true, data: { appointment: updated.value } };
      });
    }

    case "cancel_appointment": {
      const appointmentId = strOrNull(input.appointmentId);
      const current = appointmentId
        ? await prisma.appointment.findFirst({ where: { id: appointmentId, businessId } })
        : null;
      if (!current) return deny("not_found");

      return withKey(ctx, tool, idempotencyKey, input, async (tx) => {
        const cancelled = await cancelAppointment({ businessId, actor, id: appointmentId! }, tx);
        if (!cancelled.ok) return serviceDeny(cancelled.error);
        return { ok: true, data: { appointment: cancelled.value } };
      });
    }

    case "get_vehicle": {
      const vehicleId = strOrNull(input.vehicleId ?? input.id);
      if (vehicleId) {
        const vehicle = await prisma.vehicle.findFirst({ where: { id: vehicleId, businessId } });
        if (!vehicle) return deny("not_found");
        return { ok: true, data: { vehicle } };
      }
      const plate = strOrNull(input.plate);
      const contactId = strOrNull(input.contactId);
      const vehicles = await prisma.vehicle.findMany({
        where: {
          businessId,
          ...(plate ? { plate } : {}),
          ...(contactId ? { contactId } : {}),
        },
        take: 100,
        orderBy: { createdAt: "desc" },
      });
      return { ok: true, data: { vehicles } };
    }

    case "create_vehicle": {
      const contactId = strOrNull(input.contactId);
      if (!contactId) return deny("invalid_input");
      const make = parseText(input.make, 100);
      const model = parseText(input.model, 100);
      if (!make || !model) return deny("invalid_input");
      let plate: string | null = null;
      if (input.plate !== undefined && input.plate !== null) {
        plate = parseText(input.plate, 20);
        if (plate === null) return deny("invalid_input");
      }
      const business = await prisma.business.findUnique({ where: { id: businessId } });
      if (!business) return deny("not_found");
      const config = normalizeConfig(business.config as Record<string, unknown>);
      if (!isMakeServiceable(config, make)) return deny("vehicle_make_not_serviceable");
      const contact = await prisma.contact.findFirst({ where: { id: contactId, businessId } });
      if (!contact) return deny("not_found");
      return withKey(ctx, tool, idempotencyKey, input, async (tx) => {
        const db = tx ?? prisma;
        const vehicle = await db.vehicle.create({ data: { businessId, contactId, make, model, plate } });
        await recordActivity({
          businessId, eventType: "vehicle.created", actorType: actor.kind, actorId: actor.id,
          entityType: "vehicle", entityId: vehicle.id,
          metadata: { make: vehicle.make, model: vehicle.model },
        }, tx);
        return { ok: true, data: { vehicle } };
      });
    }

    case "update_vehicle": {
      const vehicleId = strOrNull(input.vehicleId ?? input.id);
      if (!vehicleId) return deny("not_found");
      const existing = await prisma.vehicle.findFirst({ where: { id: vehicleId, businessId } });
      if (!existing) return deny("not_found");
      const data: { contactId?: string; make?: string; model?: string; plate?: string | null } = {};
      if (input.contactId !== undefined) {
        const contactId = strOrNull(input.contactId);
        if (!contactId) return deny("invalid_input");
        data.contactId = contactId;
      }
      if (input.make !== undefined) {
        const make = parseText(input.make, 100);
        if (!make) return deny("invalid_input");
        data.make = make;
      }
      if (input.model !== undefined) {
        const model = parseText(input.model, 100);
        if (!model) return deny("invalid_input");
        data.model = model;
      }
      if (input.plate !== undefined) {
        if (input.plate === null || input.plate === "") {
          data.plate = null;
        } else {
          const plate = parseText(input.plate, 20);
          if (!plate) return deny("invalid_input");
          data.plate = plate;
        }
      }
      if (Object.keys(data).length === 0) return deny("empty_update");
      if (data.contactId !== undefined) {
        const contact = await prisma.contact.findFirst({ where: { id: data.contactId, businessId } });
        if (!contact) return deny("not_found");
      }
      if (data.make !== undefined) {
        const business = await prisma.business.findUnique({ where: { id: businessId } });
        if (!business) return deny("not_found");
        const config = normalizeConfig(business.config as Record<string, unknown>);
        if (!isMakeServiceable(config, data.make)) return deny("vehicle_make_not_serviceable");
      }
      return withKey(ctx, tool, idempotencyKey, input, async (tx) => {
        const db = tx ?? prisma;
        const vehicle = await db.vehicle.update({ where: { id: vehicleId, businessId }, data });
        await recordActivity({
          businessId, eventType: "vehicle.updated", actorType: actor.kind, actorId: actor.id,
          entityType: "vehicle", entityId: vehicle.id,
          metadata: { make: vehicle.make, model: vehicle.model },
        }, tx);
        return { ok: true, data: { vehicle } };
      });
    }
  }
}
