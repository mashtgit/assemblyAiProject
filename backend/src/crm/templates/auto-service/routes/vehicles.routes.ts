import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../../../auth/middleware.js";
import type { Config } from "../../../../config.js";
import { prisma } from "../../../../db/client.js";
import type { Actor } from "../../../core/services/authorization.js";
import { requireMembership, type Membership } from "../../../core/services/membership.js";
import { recordActivity } from "../../../core/services/activity.js";
import { ModuleAccessDenied, requireModuleAccess } from "../../../core/services/policy.js";
import { assertSameBusiness } from "../../../core/services/tenant-scope.js";

// Maps any policy denial to this route's legacy 404 body; other failures still surface as 500.
async function vehiclesDenied(
  membership: Membership,
  userId: string,
  action: "read" | "write",
): Promise<{ error: string } | null> {
  const actor: Actor = { kind: "user", id: userId };
  try {
    await requireModuleAccess(membership, actor, "vehicles", action);
    return null;
  } catch (e) {
    if (e instanceof ModuleAccessDenied) return { error: "vehicles module disabled" };
    throw e;
  }
}

function parseText(raw: unknown, maxLength: number): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value.length >= 1 && value.length <= maxLength ? value : null;
}

function parseContactId(raw: unknown): string | null {
  return typeof raw === "string" ? raw.trim() || null : null;
}

export const vehiclesRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/vehicles", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await vehiclesDenied(membership, req.userId!, "read");
    if (denied) {
      return reply.code(404).send(denied);
    }

    const query = req.query as { contactId?: unknown };
    const contactId = typeof query.contactId === "string" ? query.contactId.trim() : "";
    const vehicles = await prisma.vehicle.findMany({
      where: contactId ? { businessId, contactId } : { businessId },
      take: 100,
      orderBy: { createdAt: "desc" },
    });
    return { vehicles };
  });

  app.post("/api/businesses/:businessId/vehicles", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await vehiclesDenied(membership, req.userId!, "write");
    if (denied) {
      return reply.code(404).send(denied);
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const contactId = parseContactId(body.contactId);
    if (contactId === null) {
      return reply.code(400).send({ error: "contactId is required", field: "contactId" });
    }
    const make = parseText(body.make, 100);
    if (make === null) {
      return reply.code(400).send({ error: "make must be 1-100 characters", field: "make" });
    }
    const model = parseText(body.model, 100);
    if (model === null) {
      return reply.code(400).send({ error: "model must be 1-100 characters", field: "model" });
    }
    const fuel = parseText(body.fuel, 100);
    if (fuel === null) {
      return reply.code(400).send({ error: "fuel must be 1-100 characters", field: "fuel" });
    }
    let plate: string | null = null;
    if (body.plate !== undefined && body.plate !== null) {
      plate = parseText(body.plate, 20);
      if (plate === null) {
        return reply.code(400).send({ error: "plate must be 1-20 characters", field: "plate" });
      }
    }

    if (!await assertSameBusiness(membership, "contact", contactId)) {
      return reply.code(404).send({ error: "contact not found", code: "contact_not_found", field: "contactId" });
    }
    const vehicle = await prisma.vehicle.create({ data: { businessId, contactId, make, model, fuel, plate } });
    await recordActivity({
      businessId, eventType: "vehicle.created", actorType: "user", actorId: req.userId!,
      entityType: "vehicle", entityId: vehicle.id, metadata: { make: vehicle.make, model: vehicle.model, fuel: vehicle.fuel },
    });
    return { vehicle };
  });

  app.put("/api/businesses/:businessId/vehicles/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await vehiclesDenied(membership, req.userId!, "write");
    if (denied) {
      return reply.code(404).send(denied);
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { contactId?: string; make?: string; model?: string; fuel?: string | null; plate?: string | null } = {};
    if (body.contactId !== undefined) {
      const contactId = parseContactId(body.contactId);
      if (contactId === null) {
        return reply.code(400).send({ error: "contactId is required", field: "contactId" });
      }
      data.contactId = contactId;
    }
    if (body.make !== undefined) {
      const make = parseText(body.make, 100);
      if (make === null) {
        return reply.code(400).send({ error: "make must be 1-100 characters", field: "make" });
      }
      data.make = make;
    }
    if (body.model !== undefined) {
      const model = parseText(body.model, 100);
      if (model === null) {
        return reply.code(400).send({ error: "model must be 1-100 characters", field: "model" });
      }
      data.model = model;
    }
    if (body.fuel !== undefined) {
      const fuel = body.fuel === null ? null : parseText(body.fuel, 100);
      if (body.fuel !== null && fuel === null) {
        return reply.code(400).send({ error: "fuel must be 1-100 characters", field: "fuel" });
      }
      data.fuel = fuel;
    }
    if (body.plate !== undefined) {
      const plate = body.plate === null ? null : parseText(body.plate, 20);
      if (body.plate !== null && plate === null) {
        return reply.code(400).send({ error: "plate must be 1-20 characters", field: "plate" });
      }
      data.plate = plate;
    }
    if (Object.keys(data).length === 0) {
      return reply.code(400).send({ error: "no fields to update", code: "empty_update" });
    }
    if (data.contactId !== undefined) {
      if (!await assertSameBusiness(membership, "contact", data.contactId)) {
        return reply.code(404).send({ error: "contact not found", code: "contact_not_found", field: "contactId" });
      }
    }

    try {
      const vehicle = await prisma.vehicle.update({ where: { id, businessId }, data });
      await recordActivity({
        businessId, eventType: "vehicle.updated", actorType: "user", actorId: req.userId!,
        entityType: "vehicle", entityId: vehicle.id, metadata: { make: vehicle.make, model: vehicle.model, fuel: vehicle.fuel },
      });
      return { vehicle };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "vehicle not found" });
      }
      throw e;
    }
  });

  app.delete("/api/businesses/:businessId/vehicles/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await vehiclesDenied(membership, req.userId!, "write");
    if (denied) {
      return reply.code(404).send(denied);
    }

    const count = await prisma.appointment.count({ where: { businessId, vehicleId: id } });
    if (count > 0) {
      return reply.code(409).send({ error: "vehicle in use", code: "in_use" });
    }
    try {
      await prisma.vehicle.delete({ where: { id, businessId } });
      await recordActivity({
        businessId, eventType: "vehicle.deleted", actorType: "user", actorId: req.userId!,
        entityType: "vehicle", entityId: id,
      });
      return { ok: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "vehicle not found" });
      }
      throw e;
    }
  });
};
