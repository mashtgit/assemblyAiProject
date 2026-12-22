import { prisma } from "../../../db/client.js";
import { recordActivity } from "../../core/services/activity.js";
import { normalizeConfig } from "../../core/services/schedule.js";
import { deny, parseText, strOrNull, type CrmToolDefinition } from "../../core/agent/tools/contract.js";
import { isFuelServiceable, isMakeServiceable } from "./config.js";

/** The three vehicle tools auto_service adds beyond the core 11. */
export const autoServiceAgentTools: readonly CrmToolDefinition[] = [
  {
    name: "get_vehicle",
    description: "Find business vehicles, optionally by license plate or contact.",
    parameters: {
      plate: { type: "string", description: "License plate to search for" },
      contactId: { type: "string", description: "Optional contact id the vehicle belongs to" },
      vehicleId: { type: "string", description: "Optional exact vehicle id" },
    },
    moduleKey: "vehicles",
    action: "read",
    handler: async (ctx, input) => {
      const vehicleId = strOrNull(input.vehicleId ?? input.id);
      if (vehicleId) {
        const vehicle = await prisma.vehicle.findFirst({
          where: { id: vehicleId, businessId: ctx.businessId },
        });
        if (!vehicle) return deny("not_found");
        return { ok: true, data: { vehicle } };
      }
      const plate = strOrNull(input.plate);
      const contactId = strOrNull(input.contactId);
      const vehicles = await prisma.vehicle.findMany({
        where: {
          businessId: ctx.businessId,
          ...(plate ? { plate } : {}),
          ...(contactId ? { contactId } : {}),
        },
        take: 100,
        orderBy: { createdAt: "desc" },
      });
      return { ok: true, data: { vehicles } };
    },
  },
  {
    name: "create_vehicle",
    description: "Save a vehicle for a contact (auto service). The make and fuel type must be ones the business services.",
    parameters: {
      contactId: { type: "string", description: "Owner contact id" },
      make: { type: "string", description: "Car make, e.g. Toyota" },
      model: { type: "string", description: "Car model" },
      fuel: { type: "string", description: "Fuel type, e.g. Gasoline" },
      plate: { type: "string", description: "Optional license plate" },
    },
    required: ["contactId", "make", "model", "fuel"],
    moduleKey: "vehicles",
    action: "write",
    handler: async (ctx, input, helpers) => {
      const contactId = strOrNull(input.contactId);
      if (!contactId) return deny("invalid_input");
      const make = parseText(input.make, 100);
      const model = parseText(input.model, 100);
      const fuel = parseText(input.fuel, 100);
      if (!make || !model || !fuel) return deny("invalid_input");
      let plate: string | null = null;
      if (input.plate !== undefined && input.plate !== null) {
        plate = parseText(input.plate, 20);
        if (plate === null) return deny("invalid_input");
      }
      const business = await prisma.business.findUnique({ where: { id: ctx.businessId } });
      if (!business) return deny("not_found");
      const config = normalizeConfig(business.config as Record<string, unknown>);
      if (!isMakeServiceable(config, make)) return deny("vehicle_make_not_serviceable");
      if (!isFuelServiceable(config, fuel)) return deny("vehicle_fuel_not_serviceable");
      const contact = await prisma.contact.findFirst({ where: { id: contactId, businessId: ctx.businessId } });
      if (!contact) return deny("not_found");
      return helpers.withKey(async (tx) => {
        const db = tx ?? prisma;
        const vehicle = await db.vehicle.create({
          data: { businessId: ctx.businessId, contactId, make, model, fuel, plate },
        });
        await recordActivity(
          {
            businessId: ctx.businessId,
            eventType: "vehicle.created",
            actorType: ctx.principal.kind,
            actorId: ctx.principal.id,
            entityType: "vehicle",
            entityId: vehicle.id,
            metadata: { make: vehicle.make, model: vehicle.model, fuel: vehicle.fuel },
          },
          tx,
        );
        return { ok: true, data: { vehicle } };
      });
    },
  },
  {
    name: "update_vehicle",
    description: "Update an existing vehicle (auto service).",
    parameters: {
      vehicleId: { type: "string", description: "Vehicle id to update" },
      contactId: { type: "string", description: "New owner contact id" },
      make: { type: "string", description: "New car make (must be serviced by the business)" },
      model: { type: "string", description: "New car model" },
      fuel: { type: "string", description: "New fuel type (must be serviced by the business)" },
      plate: { type: "string", description: "New license plate" },
    },
    required: ["vehicleId"],
    moduleKey: "vehicles",
    action: "write",
    handler: async (ctx, input, helpers) => {
      const vehicleId = strOrNull(input.vehicleId ?? input.id);
      if (!vehicleId) return deny("not_found");
      const existing = await prisma.vehicle.findFirst({ where: { id: vehicleId, businessId: ctx.businessId } });
      if (!existing) return deny("not_found");
      const data: { contactId?: string; make?: string; model?: string; fuel?: string; plate?: string | null } = {};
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
      if (input.fuel !== undefined) {
        const fuel = parseText(input.fuel, 100);
        if (!fuel) return deny("invalid_input");
        data.fuel = fuel;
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
        const contact = await prisma.contact.findFirst({ where: { id: data.contactId, businessId: ctx.businessId } });
        if (!contact) return deny("not_found");
      }
      if (data.make !== undefined || data.fuel !== undefined) {
        const business = await prisma.business.findUnique({ where: { id: ctx.businessId } });
        if (!business) return deny("not_found");
        const config = normalizeConfig(business.config as Record<string, unknown>);
        if (data.make !== undefined && !isMakeServiceable(config, data.make)) return deny("vehicle_make_not_serviceable");
        if (data.fuel !== undefined && !isFuelServiceable(config, data.fuel)) return deny("vehicle_fuel_not_serviceable");
      }
      return helpers.withKey(async (tx) => {
        const db = tx ?? prisma;
        const vehicle = await db.vehicle.update({ where: { id: vehicleId, businessId: ctx.businessId }, data });
        await recordActivity(
          {
            businessId: ctx.businessId,
            eventType: "vehicle.updated",
            actorType: ctx.principal.kind,
            actorId: ctx.principal.id,
            entityType: "vehicle",
            entityId: vehicle.id,
            metadata: { make: vehicle.make, model: vehicle.model, fuel: vehicle.fuel },
          },
          tx,
        );
        return { ok: true, data: { vehicle } };
      });
    },
  },
];
