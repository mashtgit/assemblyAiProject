import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../../../auth/middleware.js";
import type { Config } from "../../../../config.js";
import { prisma } from "../../../../db/client.js";
import type { Actor } from "../../../core/services/authorization.js";
import { requireMembership, type Membership } from "../../../core/services/membership.js";
import { recordActivity } from "../../../core/services/activity.js";
import { ModuleAccessDenied, requireModuleAccess } from "../../../core/services/policy.js";
import { assertSameBusiness } from "../../../core/services/tenant-scope.js";

// Any policy denial (incompatible / not entitled / disabled) is one 404 body;
// non-policy failures still surface as 500.
async function repairOrdersDenied(
  membership: Membership,
  userId: string,
  action: "read" | "write",
): Promise<{ error: string } | null> {
  const actor: Actor = { kind: "user", id: userId };
  try {
    await requireModuleAccess(membership, actor, "repair_orders", action);
    return null;
  } catch (e) {
    if (e instanceof ModuleAccessDenied) return { error: "repair orders module disabled" };
    throw e;
  }
}

function parseId(raw: unknown): string | null {
  return typeof raw === "string" ? raw.trim() || null : null;
}

function parseText(raw: unknown, maxLength: number): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value.length >= 1 && value.length <= maxLength ? value : null;
}

// undefined = present but invalid; null = absent/empty.
function parseOptionalText(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || raw.length > 2000) return undefined;
  return raw.trim() || null;
}

const REF_ERRORS = {
  contact: { error: "contact not found", code: "contact_not_found", field: "contactId" },
  vehicle: { error: "vehicle not found", code: "vehicle_not_found", field: "vehicleId" },
  appointment: { error: "appointment not found", code: "appointment_not_found", field: "appointmentId" },
} as const;

const DUPLICATE_NUMBER = { error: "repair order number already exists", code: "duplicate_number", field: "number" };

export const repairOrdersRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/repair-orders", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) return reply.code(404).send({ error: "business not found" });
    const denied = await repairOrdersDenied(membership, req.userId!, "read");
    if (denied) return reply.code(404).send(denied);

    const query = req.query as { contactId?: unknown };
    const contactId = typeof query.contactId === "string" ? query.contactId.trim() : "";
    const repairOrders = await prisma.repairOrder.findMany({
      where: contactId ? { businessId, contactId } : { businessId },
      take: 100,
      orderBy: { createdAt: "desc" },
    });
    return { repairOrders };
  });

  app.post("/api/businesses/:businessId/repair-orders", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) return reply.code(404).send({ error: "business not found" });
    const denied = await repairOrdersDenied(membership, req.userId!, "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const contactId = parseId(body.contactId);
    if (contactId === null) return reply.code(400).send({ error: "contactId is required", field: "contactId" });
    const vehicleId = parseId(body.vehicleId);
    if (vehicleId === null) return reply.code(400).send({ error: "vehicleId is required", field: "vehicleId" });
    const number = parseText(body.number, 50);
    if (number === null) return reply.code(400).send({ error: "number must be 1-50 characters", field: "number" });
    const status = body.status === undefined ? "open" : parseText(body.status, 30);
    if (status === null) return reply.code(400).send({ error: "status must be 1-30 characters", field: "status" });
    const appointmentId = parseId(body.appointmentId);
    const complaint = parseOptionalText(body.complaint);
    if (complaint === undefined) return reply.code(400).send({ error: "complaint must be a string up to 2000 characters", field: "complaint" });
    const workSummary = parseOptionalText(body.workSummary);
    if (workSummary === undefined) return reply.code(400).send({ error: "workSummary must be a string up to 2000 characters", field: "workSummary" });

    if (!await assertSameBusiness(membership, "contact", contactId)) return reply.code(404).send(REF_ERRORS.contact);
    if (!await prisma.vehicle.findFirst({ where: { id: vehicleId, businessId } })) return reply.code(404).send(REF_ERRORS.vehicle);
    if (!await assertSameBusiness(membership, "appointment", appointmentId)) return reply.code(404).send(REF_ERRORS.appointment);

    const vehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
    if (vehicle?.contactId !== contactId) {
      return reply.code(400).send({ error: "vehicle does not belong to contact", code: "vehicle_contact_mismatch", field: "vehicleId" });
    }

    try {
      const repairOrder = await prisma.repairOrder.create({
        data: { businessId, contactId, vehicleId, appointmentId, number, status, complaint, workSummary },
      });
      await recordActivity({
        businessId, eventType: "repair_order.created", actorType: "user", actorId: req.userId!,
        entityType: "repair_order", entityId: repairOrder.id,
        metadata: { number: repairOrder.number, status: repairOrder.status },
      });
      return { repairOrder };
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") return reply.code(409).send(DUPLICATE_NUMBER);
      throw e;
    }
  });

  app.put("/api/businesses/:businessId/repair-orders/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) return reply.code(404).send({ error: "business not found" });
    const denied = await repairOrdersDenied(membership, req.userId!, "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { contactId?: string; vehicleId?: string; appointmentId?: string | null; number?: string; status?: string; complaint?: string | null; workSummary?: string | null } = {};
    if (body.contactId !== undefined) {
      const contactId = parseId(body.contactId);
      if (contactId === null) return reply.code(400).send({ error: "contactId is required", field: "contactId" });
      data.contactId = contactId;
    }
    if (body.vehicleId !== undefined) {
      const vehicleId = parseId(body.vehicleId);
      if (vehicleId === null) return reply.code(400).send({ error: "vehicleId is required", field: "vehicleId" });
      data.vehicleId = vehicleId;
    }
    if (body.appointmentId !== undefined) data.appointmentId = parseId(body.appointmentId);
    if (body.number !== undefined) {
      const number = parseText(body.number, 50);
      if (number === null) return reply.code(400).send({ error: "number must be 1-50 characters", field: "number" });
      data.number = number;
    }
    if (body.status !== undefined) {
      const status = parseText(body.status, 30);
      if (status === null) return reply.code(400).send({ error: "status must be 1-30 characters", field: "status" });
      data.status = status;
    }
    if (body.complaint !== undefined) {
      const complaint = parseOptionalText(body.complaint);
      if (complaint === undefined) return reply.code(400).send({ error: "complaint must be a string up to 2000 characters", field: "complaint" });
      data.complaint = complaint;
    }
    if (body.workSummary !== undefined) {
      const workSummary = parseOptionalText(body.workSummary);
      if (workSummary === undefined) return reply.code(400).send({ error: "workSummary must be a string up to 2000 characters", field: "workSummary" });
      data.workSummary = workSummary;
    }
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: "no fields to update", code: "empty_update" });

    const existing = await prisma.repairOrder.findUnique({ where: { id, businessId } });
    if (!existing) return reply.code(404).send({ error: "repair order not found" });

    if (data.contactId !== undefined && !await assertSameBusiness(membership, "contact", data.contactId)) return reply.code(404).send(REF_ERRORS.contact);
    if (data.vehicleId !== undefined && !await prisma.vehicle.findFirst({ where: { id: data.vehicleId, businessId } })) return reply.code(404).send(REF_ERRORS.vehicle);
    if (data.appointmentId && !await assertSameBusiness(membership, "appointment", data.appointmentId)) return reply.code(404).send(REF_ERRORS.appointment);

    const effectiveContactId = data.contactId ?? existing.contactId;
    const effectiveVehicleId = data.vehicleId ?? existing.vehicleId;
    if (effectiveContactId && effectiveVehicleId) {
      const vehicle = await prisma.vehicle.findUnique({ where: { id: effectiveVehicleId } });
      if (vehicle?.contactId !== effectiveContactId) {
        return reply.code(400).send({ error: "vehicle does not belong to contact", code: "vehicle_contact_mismatch", field: "vehicleId" });
      }
    }

    try {
      const repairOrder = await prisma.repairOrder.update({ where: { id, businessId }, data });
      await recordActivity({
        businessId, eventType: "repair_order.updated", actorType: "user", actorId: req.userId!,
        entityType: "repair_order", entityId: repairOrder.id,
        metadata: { number: repairOrder.number, status: repairOrder.status },
      });
      return { repairOrder };
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "P2025") return reply.code(404).send({ error: "repair order not found" });
      if (code === "P2002") return reply.code(409).send(DUPLICATE_NUMBER);
      throw e;
    }
  });

  app.delete("/api/businesses/:businessId/repair-orders/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) return reply.code(404).send({ error: "business not found" });
    const denied = await repairOrdersDenied(membership, req.userId!, "write");
    if (denied) return reply.code(404).send(denied);

    try {
      await prisma.repairOrder.delete({ where: { id, businessId } });
      await recordActivity({
        businessId, eventType: "repair_order.deleted", actorType: "user", actorId: req.userId!,
        entityType: "repair_order", entityId: id,
      });
      return { ok: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") return reply.code(404).send({ error: "repair order not found" });
      throw e;
    }
  });
};
