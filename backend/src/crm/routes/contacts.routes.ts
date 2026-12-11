import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../auth/middleware.js";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { normalizeE164 } from "../../validators/twilio.js";
import { requireMembership } from "../services/membership.js";
import { recordActivity } from "../services/activity.js";

function parseName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  return name.length >= 1 && name.length <= 100 ? name : null;
}

function parsePhone(raw: unknown): string | null {
  try {
    return normalizeE164(typeof raw === "string" ? raw : "");
  } catch {
    return null;
  }
}

export const contactsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/contacts", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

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

    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = parseName(body.name);
    if (name === null) {
      return reply.code(400).send({ error: "name must be 1-100 characters", field: "name" });
    }
    const phone = parsePhone(body.phone);
    if (phone === null) {
      return reply.code(400).send({ error: "invalid phone", code: "invalid_e164", field: "phone" });
    }
    const taken = await prisma.contact.findFirst({ where: { businessId, phone } });
    if (taken) {
      return reply.code(409).send({ error: "phone already in use", code: "phone_taken", field: "phone" });
    }

    const note = typeof body.note === "string" ? body.note.trim() || null : null;
    const contact = await prisma.contact.create({ data: { businessId, name, phone, note } });
    await recordActivity({
      businessId, eventType: "contact.created", actorType: "user", actorId: req.userId!,
      entityType: "contact", entityId: contact.id, metadata: { name: contact.name },
    });
    return { contact };
  });

  app.put("/api/businesses/:businessId/contacts/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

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

    const contact = await prisma.contact.update({ where: { id, businessId }, data });
    await recordActivity({
      businessId, eventType: "contact.updated", actorType: "user", actorId: req.userId!,
      entityType: "contact", entityId: contact.id, metadata: { name: contact.name },
    });
    return { contact };
  });

  app.delete("/api/businesses/:businessId/contacts/:id", { preHandler: guard }, async (req, reply) => {
    const { businessId, id } = req.params as { businessId: string; id: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

    const count = await prisma.appointment.count({ where: { businessId, contactId: id } });
    if (count > 0) {
      return reply.code(409).send({ error: "contact in use", code: "contact_in_use" });
    }
    await prisma.contact.delete({ where: { id, businessId } });
    await recordActivity({
      businessId, eventType: "contact.deleted", actorType: "user", actorId: req.userId!,
      entityType: "contact", entityId: id,
    });
    return { ok: true };
  });
};
