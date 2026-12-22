import { prisma } from "../../../db/client.js";
import type { ServiceError } from "../../core/services/service-result.js";
import type {
  AppointmentPrepareContext,
  AppointmentValidateContext,
  TemplateAppointmentHooks,
} from "../types.js";
import { isFuelServiceable, isMakeServiceable } from "./config.js";

function err(status: number, error: string, code?: string, field?: string): ServiceError {
  const serviceError: ServiceError = { status, error };
  if (code) serviceError.code = code;
  if (field) serviceError.field = field;
  return serviceError;
}

/** null/absent/empty -> null; non-string -> undefined (invalid); otherwise trimmed id. */
function parseVehicleId(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return undefined;
  return raw.trim() || null;
}

/** Only null/undefined/string are clearable; any other type is a client error. */
function isClearableId(raw: unknown): boolean {
  return raw === null || raw === undefined || typeof raw === "string";
}

async function prepareWrite(
  ctx: AppointmentPrepareContext,
): Promise<{ extraData?: Record<string, unknown> } | { error: ServiceError }> {
  const { raw, fields } = ctx;
  const extraData: Record<string, unknown> = {};

  if (ctx.mode === "create") {
    const vehicleId = parseVehicleId(raw.vehicleId);
    if (vehicleId === undefined) {
      return { error: err(400, "invalid vehicleId", undefined, "vehicleId") };
    }
    let vehicle: { contactId: string } | null = null;
    if (vehicleId) {
      vehicle = await prisma.vehicle.findFirst({
        where: { id: vehicleId, businessId: ctx.businessId },
        select: { contactId: true },
      });
      if (!vehicle) {
        return { error: err(404, "vehicle not found", "vehicle_not_found", "vehicleId") };
      }
    }
    if (!vehicleId) {
      return { error: err(400, "vehicleId is required for auto service", "vehicle_required", "vehicleId") };
    }
    if (!fields.serviceId) {
      return { error: err(400, "serviceId is required for auto service", "service_required", "serviceId") };
    }
    if (vehicle && vehicle.contactId !== fields.contactId) {
      return { error: err(400, "vehicle does not belong to contact", "vehicle_contact_mismatch", "vehicleId") };
    }
    extraData.vehicleId = vehicleId;
    return { extraData };
  }

  // update
  if ("vehicleId" in raw) {
    if (!isClearableId(raw.vehicleId)) {
      return { error: err(400, "invalid vehicleId", undefined, "vehicleId") };
    }
    const vehicleId = parseVehicleId(raw.vehicleId);
    // clearable guarantees null or string here; empty string maps to null.
    extraData.vehicleId = vehicleId ?? null;
    if (vehicleId) {
      const vehicle = await prisma.vehicle.findFirst({
        where: { id: vehicleId, businessId: ctx.businessId },
        select: { contactId: true },
      });
      if (!vehicle) {
        return { error: err(404, "vehicle not found", "vehicle_not_found", "vehicleId") };
      }
    }
  }

  const effectiveContactId = fields.contactId;
  const effectiveVehicleId =
    (extraData.vehicleId as string | null | undefined) ?? (ctx.current?.vehicleId ?? null);

  if (effectiveContactId && effectiveVehicleId) {
    const vehicle = await prisma.vehicle.findUnique({
      where: { id: effectiveVehicleId },
      select: { contactId: true },
    });
    if (vehicle?.contactId !== effectiveContactId) {
      return { error: err(400, "vehicle does not belong to contact", "vehicle_contact_mismatch", "vehicleId") };
    }
  }

  if ("vehicleId" in raw || "serviceId" in raw || "contactId" in raw) {
    if (!effectiveVehicleId) {
      return { error: err(400, "vehicleId is required for auto service", "vehicle_required", "vehicleId") };
    }
    if (!fields.serviceId) {
      return { error: err(400, "serviceId is required for auto service", "service_required", "serviceId") };
    }
  }

  return { extraData };
}

async function validateWrite(ctx: AppointmentValidateContext): Promise<ServiceError | null> {
  if (ctx.mode === "create") {
    const vehicleId = ctx.values.vehicleId as string | null | undefined;
    if (vehicleId) {
      const vehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId }, select: { make: true, fuel: true } });
      if (vehicle && !isMakeServiceable(ctx.config, vehicle.make)) {
        return err(400, "vehicle make is not serviced", "vehicle_make_not_serviceable", "vehicleId");
      }
      if (vehicle && !isFuelServiceable(ctx.config, vehicle.fuel)) {
        return err(400, "vehicle fuel type is not serviced", "vehicle_fuel_not_serviceable", "vehicleId");
      }
    }
    return null;
  }

  // update: only relation-touching updates validate the make.
  const raw = ctx.raw;
  if (!("vehicleId" in raw) && !("serviceId" in raw) && !("contactId" in raw)) return null;

  const effectiveVehicleId =
    (ctx.values.vehicleId as string | null | undefined) ?? (ctx.current?.vehicleId ?? null);

  if (effectiveVehicleId) {
    const vehicle = await prisma.vehicle.findUnique({ where: { id: effectiveVehicleId }, select: { make: true, fuel: true } });
    if (vehicle && !isMakeServiceable(ctx.config, vehicle.make)) {
      return err(400, "vehicle make is not serviced", "vehicle_make_not_serviceable", "vehicleId");
    }
    if (vehicle && !isFuelServiceable(ctx.config, vehicle.fuel)) {
      return err(400, "vehicle fuel type is not serviced", "vehicle_fuel_not_serviceable", "vehicleId");
    }
  }
  return null;
}

export const autoAppointmentHooks: TemplateAppointmentHooks = { prepareWrite, validateWrite };
