import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../auth/middleware.js";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { createContact, parsePhone } from "../services/contacts.js";
import { parseName } from "../services/name.js";
import { serviceErrorBody } from "../services/service-result.js";
import { requireMembership } from "../services/membership.js";
import { moduleDenied } from "../services/policy.js";
import { recordActivity } from "../services/activity.js";

export const contactsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/contacts", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "contacts", "read");
    if (denied) return reply.code(404).send(denied);

    const { q } = req.query as { q?: unknown };
    const search = typeof q === "string" ? q.trim() : "";
    const contacts = await prisma.contact.findMany({
      where: search
        ? {
            businessId,
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { phone: { contains: search, mode: "insensitive" } },
            ],
          }
        : { businessId },
      take: 100,
      orderBy: { createdAt: "desc" },
    });
    return { contacts };
  });

  app.post("/api/businesses/:businessId/contacts", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "contacts", "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await createContact({
      businessId, actor: { kind: "user", id: req.userId! },
      name: body.name, phone: body.phone, note: body.note,
    });
    if (!result.ok) {
      return reply.code(result.error.status).send(serviceErrorBody(result.error));
    }
    return { contact: result.value };
  });

  app.put("/api/businesses/:businessId/contacts/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "contacts", "write");
    if (denied) return reply.code(404).send(denied);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const data: { name?: string; phone?: string; note?: string | null } = {};
    if (body.name !== undefined) {
      const name = parseName(body.name);
      if (name === null) {
        return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
      }
      data.name = name;
    }
    if (body.phone !== undefined) {
      const phone = parsePhone(body.phone);
      if (phone === null) {
        return reply.code(400).send({ error: "invalid phone", code: "invalid_e164", field: "phone" });
      }
      const taken = await prisma.contact.findFirst({ where: { businessId, phone, id: { not: id } } });
      if (taken) {
        return reply.code(409).send({ error: "phone already in use", code: "phone_taken", field: "phone" });
      }
      data.phone = phone;
    }
    if (body.note !== undefined) {
      data.note = typeof body.note === "string" ? body.note.trim() || null : null;
    }
    if (Object.keys(data).length === 0) {
      return reply.code(400).send({ error: "no fields to update", code: "empty_update" });
    }

    try {
      const contact = await prisma.contact.update({ where: { id, businessId }, data });
      await recordActivity({
        businessId, eventType: "contact.updated", actorType: "user", actorId: req.userId!,
        entityType: "contact", entityId: contact.id, metadata: { name: contact.name },
      });
      return { contact };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "contact not found" });
      }
      throw e;
    }
  });

  app.delete("/api/businesses/:businessId/contacts/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "contacts", "write");
    if (denied) return reply.code(404).send(denied);

    const count = await prisma.appointment.count({ where: { businessId, contactId: id } });
    if (count > 0) {
      return reply.code(409).send({ error: "contact in use", code: "contact_in_use" });
    }
    try {
      await prisma.contact.delete({ where: { id, businessId } });
      await recordActivity({
        businessId, eventType: "contact.deleted", actorType: "user", actorId: req.userId!,
        entityType: "contact", entityId: id,
      });
      return { ok: true };
    } catch (e) {
      if ((e as { code?: string }).code === "P2025") {
        return reply.code(404).send({ error: "contact not found" });
      }
      throw e;
    }
  });
};
