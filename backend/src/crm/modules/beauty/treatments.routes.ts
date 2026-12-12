import type { FastifyPluginAsync } from "fastify";
import type { Prisma } from "@prisma/client";
import { authGuard } from "../../../auth/middleware.js";
import type { Config } from "../../../config.js";
import { prisma } from "../../../db/client.js";
import type { Actor } from "../../services/authorization.js";
import { requireMembership, type Membership } from "../../services/membership.js";
import { recordActivity } from "../../services/activity.js";
import { ModuleAccessDenied, requireModuleAccess } from "../../services/policy.js";
import { assertSameBusiness } from "../../services/tenant-scope.js";

// Any policy denial (incompatible / not entitled / disabled) is one 404 body;
// non-policy failures still surface as 500.
async function treatmentsDenied(
  membership: Membership,
  userId: string,
  action: "read" | "write",
): Promise<{ error: string } | null> {
  const actor: Actor = { kind: "user", id: userId };
  try {
    await requireModuleAccess(membership, actor, "treatments", action);
    return null;
  } catch (e) {
    if (e instanceof ModuleAccessDenied) return { error: "treatments module disabled" };
    throw e;
  }
}

function parseId(raw: unknown): string | null {
  return typeof raw === "string" ? raw.trim() || null : null;
}

// undefined = present but invalid; null = absent/empty.
function parseOptionalText(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || raw.length > 2000) return undefined;
  return raw.trim() || null;
}

function parsePerformedAt(raw: unknown): Date | null | undefined {
  if (raw === undefined || raw === null) return null;
  const date = new Date(String(raw));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const REF_ERRORS = {
  contact: { error: "contact not found", code: "contact_not_found", field: "contactId" },
  appointment: { error: "appointment not found", code: "appointment_not_found", field: "appointmentId" },
  employee: { error: "employee not found", code: "employee_not_found", field: "employeeId" },
  service: { error: "service not found", code: "service_not_found", field: "serviceId" },
} as const;

export const treatmentsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/treatments", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) return reply.code(404).send({ error: "business not found" });
    const denied = await treatmentsDenied(membership, req.userId!, "read");
    if (denied) return reply.code(404).send(denied);

    const query = req.query as { contactId?: unknown };
    const contactId = typeof query.contactId === "string" ? query.contactId.trim() : "";
    const treatments = await prisma.treatmentRecord.findMany({
      where: contactId ? { businessId, contactId } : { businessId },
      take: 100,
      orderBy: [{ performedAt: "desc" }, { createdAt: "desc" }],
    });
    return { treatments };
  });

  app.post("/api/businesses/:businessId/treatments", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) return reply.code(404).send({ error: "business not found" });
    const denied = await treatmentsDenied(membership, req.userId!, "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const contactId = parseId(body.contactId);
    if (contactId === null) return reply.code(400).send({ error: "contactId is required", field: "contactId" });
    const appointmentId = parseId(body.appointmentId);
    const employeeId = parseId(body.employeeId);
    const serviceId = parseId(body.serviceId);
    const notes = parseOptionalText(body.notes);
    if (notes === undefined) return reply.code(400).send({ error: "notes must be a string up to 2000 characters", field: "notes" });
    const performedAt = parsePerformedAt(body.performedAt);
    if (performedAt === undefined) return reply.code(400).send({ error: "performedAt must be a valid date", field: "performedAt" });

    if (!await assertSameBusiness(membership, "contact", contactId)) return reply.code(404).send(REF_ERRORS.contact);
    if (!await assertSameBusiness(membership, "appointment", appointmentId)) return reply.code(404).send(REF_ERRORS.appointment);
    if (!await assertSameBusiness(membership, "employee", employeeId)) return reply.code(404).send(REF_ERRORS.employee);
    if (!await assertSameBusiness(membership, "service", serviceId)) return reply.code(404).send(REF_ERRORS.service);

    const treatment = await prisma.treatmentRecord.create({
      data: { businessId, contactId, appointmentId, employeeId, serviceId, notes, performedAt: performedAt ?? undefined },
    });
    await recordActivity({
      businessId, eventType: "treatment.created", actorType: "user", actorId: req.userId!,
      entityType: "treatment", entityId: treatment.id,
    });
    return { treatment };
  });

  app.put("/api/businesses/:businessId/treatments/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) return reply.code(404).send({ error: "business not found" });
    const denied = await treatmentsDenied(membership, req.userId!, "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { contactId?: string; appointmentId?: string | null; employeeId?: string | null; serviceId?: string | null; notes?: string | null; performedAt?: Date | null } = {};
    if (body.contactId !== undefined) {
      const contactId = parseId(body.contactId);
      if (contactId === null) return reply.code(400).send({ error: "contactId is required", field: "contactId" });
      data.contactId = contactId;
    }
    if (body.appointmentId !== undefined) data.appointmentId = parseId(body.appointmentId);
    if (body.employeeId !== undefined) data.employeeId = parseId(body.employeeId);
    if (body.serviceId !== undefined) data.serviceId = parseId(body.serviceId);
    if (body.notes !== undefined) {
      const notes = parseOptionalText(body.notes);
      if (notes === undefined) return reply.code(400).send({ error: "notes must be a string up to 2000 characters", field: "notes" });
      data.notes = notes;
    }
    if (body.performedAt !== undefined) {
      if (body.performedAt === null) {
        data.performedAt = null;
      } else {
        const performedAt = parsePerformedAt(body.performedAt);
        if (performedAt === undefined || performedAt === null) return reply.code(400).send({ error: "performedAt must be a valid date", field: "performedAt" });
        data.performedAt = performedAt;
      }
    }
    if (Object.keys(data).length === 0) return reply.code(400).send({ error: "no fields to update", code: "empty_update" });

    if (data.contactId !== undefined && !await assertSameBusiness(membership, "contact", data.contactId)) return reply.code(404).send(REF_ERRORS.contact);
    if (data.appointmentId && !await assertSameBusiness(membership, "appointment", data.appointmentId)) return reply.code(404).send(REF_ERRORS.appointment);
    if (data.employeeId && !await assertSameBusiness(membership, "employee", data.employeeId)) return reply.code(404).send(REF_ERRORS.employee);
    if (data.serviceId && !await assertSameBusiness(membership, "service", data.serviceId)) return reply.code(404).send(REF_ERRORS.service);

    try {
      const treatment = await prisma.treatmentRecord.update({
        where: { id, businessId },
        data: data as Prisma.TreatmentRecordUncheckedUpdateInput,
      });
      await recordActivity({
        businessId, eventType: "treatment.updated", actorType: "user", actorId: req.userId!,
        entityType: "treatment", entityId: treatment.id,
      });
      return { treatment };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") return reply.code(404).send({ error: "treatment not found" });
      throw e;
    }
  });

  app.delete("/api/businesses/:businessId/treatments/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) return reply.code(404).send({ error: "business not found" });
    const denied = await treatmentsDenied(membership, req.userId!, "write");
    if (denied) return reply.code(404).send(denied);

    try {
      await prisma.treatmentRecord.delete({ where: { id, businessId } });
      await recordActivity({
        businessId, eventType: "treatment.deleted", actorType: "user", actorId: req.userId!,
        entityType: "treatment", entityId: id,
      });
      return { ok: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") return reply.code(404).send({ error: "treatment not found" });
      throw e;
    }
  });
};
