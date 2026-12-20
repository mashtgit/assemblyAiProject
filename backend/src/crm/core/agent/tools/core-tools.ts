import { prisma } from "../../../../db/client.js";
import { getTemplate } from "../../../templates/index.js";
import {
  cancelAppointment,
  createAppointment,
  listFreeSlots,
  updateAppointment,
} from "../../services/appointments.js";
import { createContact, updateContact } from "../../services/contacts.js";
import { getWorkingIntervals, normalizeConfig, weekdayOf } from "../../services/schedule.js";
import { isLocalDate } from "../../settings/validators.js";
import { deny, serviceDeny, strOrNull, type CrmToolDefinition } from "./contract.js";

function parseDateInput(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw !== "string") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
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
 * The 11 core tools, in the existing relative order. Auto service extends
 * `get_business`/`create_appointment` via the template's `extendAgentTools`;
 * vehicle tools live in the auto-service template folder.
 */
export const coreToolDefinitions: readonly CrmToolDefinition[] = [
  {
    name: "get_business",
    description: "Get basic information about the business the caller is speaking with",
    parameters: {},
    moduleKey: null,
    action: "read",
    handler: async (ctx) => {
      const business = await prisma.business.findUnique({ where: { id: ctx.businessId } });
      if (!business) return deny("not_found");
      const extras = getTemplate(business.industry)?.businessInfo?.(business) ?? {};
      return {
        ok: true,
        data: {
          business: { id: business.id, name: business.name, industry: business.industry, ...extras },
        },
      };
    },
  },
  {
    name: "get_business_hours",
    description:
      "Get business working hours and closed dates; use it to answer questions like are you open on Jan 1?",
    parameters: {
      date: { type: "string", description: "Single local day in YYYY-MM-DD format" },
      from: { type: "string", description: "Start of a local date range in YYYY-MM-DD format" },
      to: { type: "string", description: "End of a local date range in YYYY-MM-DD format" },
    },
    moduleKey: null,
    action: "read",
    handler: async (ctx, input) => {
      const business = await prisma.business.findUnique({ where: { id: ctx.businessId } });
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
    },
  },
  {
    name: "list_contacts",
    description: "Search or list known contacts (clients) of the business.",
    parameters: {
      q: { type: "string", description: "Optional search text matched against contact name or phone" },
    },
    moduleKey: "contacts",
    action: "read",
    handler: async (ctx, input) => {
      const q = typeof input.q === "string" ? input.q.trim() : "";
      const contacts = await prisma.contact.findMany({
        where: q
          ? {
              businessId: ctx.businessId,
              OR: [
                { name: { contains: q, mode: "insensitive" } },
                { phone: { contains: q, mode: "insensitive" } },
              ],
            }
          : { businessId: ctx.businessId },
        take: 100,
        orderBy: { createdAt: "desc" },
      });
      return { ok: true, data: { contacts } };
    },
  },
  {
    name: "create_contact",
    description: "Save a new contact (client) to the business address book.",
    parameters: {
      firstName: { type: "string", description: "Contact's first name (required)" },
      lastName: { type: "string", description: "Contact's last name" },
      phone: { type: "string", description: "Phone number in international format, e.g. +14155550123" },
      note: { type: "string", description: "Optional note about the contact" },
    },
    required: ["firstName", "phone"],
    moduleKey: "contacts",
    action: "write",
    handler: async (ctx, input, helpers) =>
      helpers.withKey(async (tx) => {
        const created = await createContact(
          {
            businessId: ctx.businessId,
            actor: ctx.principal,
            firstName: input.firstName,
            lastName: input.lastName,
            phone: input.phone,
            note: input.note ?? null,
          },
          tx,
        );
        if (!created.ok) return serviceDeny(created.error);
        return { ok: true, data: { contact: created.value } };
      }),
  },
  {
    name: "update_contact",
    description: "Update an existing contact (client) profile.",
    parameters: {
      contactId: { type: "string", description: "Contact id to update" },
      firstName: { type: "string", description: "New first name" },
      lastName: { type: "string", description: "New last name" },
      phone: { type: "string", description: "New phone number in international format" },
      note: { type: "string", description: "New note" },
    },
    required: ["contactId"],
    moduleKey: "contacts",
    action: "write",
    handler: async (ctx, input, helpers) => {
      const id = strOrNull(input.contactId ?? input.id);
      if (!id) return deny("not_found");
      return helpers.withKey(async (tx) => {
        const updated = await updateContact(
          {
            businessId: ctx.businessId,
            actor: ctx.principal,
            id,
            firstName: input.firstName,
            lastName: input.lastName,
            phone: input.phone,
            note: input.note,
          },
          tx,
        );
        if (!updated.ok) return serviceDeny(updated.error);
        return { ok: true, data: { contact: updated.value } };
      });
    },
  },
  {
    name: "list_services",
    description: "List the services offered by the business.",
    parameters: {},
    moduleKey: "services",
    action: "read",
    handler: async (ctx) => {
      const services = await prisma.service.findMany({
        where: { businessId: ctx.businessId },
        take: 100,
        orderBy: { createdAt: "desc" },
      });
      return { ok: true, data: { services } };
    },
  },
  {
    name: "list_employees",
    description:
      "List the business's employees and their availability. available=false means the employee has no assigned services and must not be offered to the customer.",
    parameters: {},
    moduleKey: "staff",
    action: "read",
    handler: async (ctx) => {
      const employees = await prisma.employee.findMany({
        where: { businessId: ctx.businessId },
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
    },
  },
  {
    name: "list_slots",
    description: "List free appointment slots for an employee on a given day.",
    parameters: {
      day: { type: "string", description: "Day in YYYY-MM-DD format" },
      employeeId: { type: "string", description: "Employee id to check availability for" },
      serviceId: { type: "string", description: "Optional service id; its duration defines the slot length" },
    },
    required: ["day", "employeeId"],
    moduleKey: "appointments",
    action: "read",
    handler: async (ctx, input) => {
      const slots = await listFreeSlots({
        businessId: ctx.businessId,
        day: input.day,
        employeeId: input.employeeId,
        serviceId: input.serviceId,
      });
      if (!slots.ok) return serviceDeny(slots.error);
      return { ok: true, data: { slots: slots.value } };
    },
  },
  {
    name: "create_appointment",
    description: "Book an appointment for a contact at the given start time.",
    parameters: {
      contactId: { type: "string", description: "Contact id from list_contacts" },
      startsAt: { type: "string", description: "Appointment start as ISO 8601 date-time" },
      endsAt: {
        type: "string",
        description: "Appointment end as ISO 8601 date-time; derived from the service duration when omitted",
      },
      serviceId: { type: "string", description: "Service id from list_services; required for auto service" },
      employeeId: { type: "string", description: "Optional employee id" },
      status: { type: "string", description: "Optional appointment status key; defaults to booked" },
      note: { type: "string", description: "Optional note" },
    },
    required: ["contactId", "startsAt"],
    moduleKey: "appointments",
    action: "write",
    handler: async (ctx, input, helpers) => {
      const contactId = strOrNull(input.contactId);
      const contact = contactId
        ? await prisma.contact.findFirst({ where: { id: contactId, businessId: ctx.businessId } })
        : null;
      if (!contact) return deny("not_found");

      const serviceId = strOrNull(input.serviceId);
      const service = serviceId
        ? await prisma.service.findFirst({ where: { id: serviceId, businessId: ctx.businessId } })
        : null;
      if (serviceId && !service) return deny("not_found");

      const startsAt = parseDateInput(input.startsAt);
      if (!startsAt) return deny("invalid_range");
      let endsAt = parseDateInput(input.endsAt);
      if (input.endsAt !== undefined && !endsAt) return deny("invalid_range");
      endsAt ??= new Date(startsAt.getTime() + (service?.durationMinutes ?? 30) * 60_000);

      return helpers.withKey(async (tx) => {
        const created = await createAppointment(
          {
            businessId: ctx.businessId,
            actor: ctx.principal,
            source: "agent",
            body: {
              contactId,
              employeeId: strOrNull(input.employeeId),
              serviceId,
              vehicleId: strOrNull(input.vehicleId),
              status: typeof input.status === "string" && input.status ? input.status : "booked",
              startsAt,
              endsAt,
              note: typeof input.note === "string" ? input.note : null,
            },
          },
          tx,
        );
        if (!created.ok) return serviceDeny(created.error);
        return { ok: true, data: { appointment: created.value } };
      });
    },
  },
  {
    name: "reschedule_appointment",
    description: "Move an existing appointment to a new start time.",
    parameters: {
      appointmentId: { type: "string", description: "Appointment id to reschedule" },
      startsAt: { type: "string", description: "New start as ISO 8601 date-time" },
      endsAt: {
        type: "string",
        description: "Optional new end as ISO 8601 date-time; keeps the previous duration when omitted",
      },
    },
    required: ["appointmentId", "startsAt"],
    moduleKey: "appointments",
    action: "write",
    handler: async (ctx, input, helpers) => {
      const appointmentId = strOrNull(input.appointmentId);
      const current = appointmentId
        ? await prisma.appointment.findFirst({ where: { id: appointmentId, businessId: ctx.businessId } })
        : null;
      if (!current) return deny("not_found");

      const startsAt = parseDateInput(input.startsAt);
      if (!startsAt) return deny("invalid_range");
      let endsAt = parseDateInput(input.endsAt);
      if (input.endsAt !== undefined && !endsAt) return deny("invalid_range");
      endsAt ??= new Date(startsAt.getTime() + (current.endsAt.getTime() - current.startsAt.getTime()));

      return helpers.withKey(async (tx) => {
        const updated = await updateAppointment(
          {
            businessId: ctx.businessId,
            actor: ctx.principal,
            id: appointmentId!,
            body: { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
          },
          tx,
        );
        if (!updated.ok) return serviceDeny(updated.error);
        return { ok: true, data: { appointment: updated.value } };
      });
    },
  },
  {
    name: "cancel_appointment",
    description: "Cancel an existing appointment.",
    parameters: {
      appointmentId: { type: "string", description: "Appointment id to cancel" },
    },
    required: ["appointmentId"],
    moduleKey: "appointments",
    action: "write",
    handler: async (ctx, input, helpers) => {
      const appointmentId = strOrNull(input.appointmentId);
      const current = appointmentId
        ? await prisma.appointment.findFirst({ where: { id: appointmentId, businessId: ctx.businessId } })
        : null;
      if (!current) return deny("not_found");

      return helpers.withKey(async (tx) => {
        const cancelled = await cancelAppointment(
          { businessId: ctx.businessId, actor: ctx.principal, id: appointmentId! },
          tx,
        );
        if (!cancelled.ok) return serviceDeny(cancelled.error);
        return { ok: true, data: { appointment: cancelled.value } };
      });
    },
  },
];
