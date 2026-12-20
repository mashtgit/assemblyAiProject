import type { Prisma } from "@prisma/client";
import { prisma } from "../../../db/client.js";
import { normalizeE164 } from "../../../validators/twilio.js";
import { parseName } from "./name.js";
import { recordActivity } from "./activity.js";
import type { Actor } from "./authorization.js";
import { reject, type ServiceResult } from "./service-result.js";

export function parsePhone(raw: unknown): string | null {
  try {
    return normalizeE164(typeof raw === "string" ? raw : "");
  } catch {
    return null;
  }
}

function parseLastName(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const value = raw.trim();
  if (value.length === 0) return { ok: true, value: null };
  if (value.length > 100) return { ok: false };
  return { ok: true, value };
}

function displayName(firstName: string, lastName: string | null): string {
  return lastName ? `${firstName} ${lastName}` : firstName;
}

type ContactRow = Awaited<ReturnType<typeof prisma.contact.create>>;

/** Shared create used by the HTTP route and the agent tool executor. */
export async function createContact(input: {
  businessId: string;
  actor: Actor;
  firstName: unknown;
  lastName?: unknown;
  phone: unknown;
  note?: unknown;
}, tx?: Prisma.TransactionClient): Promise<ServiceResult<ContactRow>> {
  const { businessId, actor } = input;
  const db = tx ?? prisma;
  const firstName = parseName(input.firstName);
  if (firstName === null) {
    return reject(400, "firstName must be 1-100 characters", undefined, "firstName");
  }
  const lastName = parseLastName(input.lastName);
  if (!lastName.ok) {
    return reject(400, "lastName must be at most 100 characters", undefined, "lastName");
  }
  const phone = parsePhone(input.phone);
  if (phone === null) {
    return reject(400, "invalid phone", "invalid_e164", "phone");
  }
  const taken = await db.contact.findFirst({ where: { businessId, phone } });
  if (taken) {
    return reject(409, "phone already in use", "phone_taken", "phone");
  }
  const note = typeof input.note === "string" ? input.note.trim() || null : null;
  const name = displayName(firstName, lastName.value);
  const contact = await db.contact.create({
    data: { businessId, name, firstName, lastName: lastName.value, phone, note },
  });
  await recordActivity({
    businessId, eventType: "contact.created", actorType: actor.kind, actorId: actor.id,
    entityType: "contact", entityId: contact.id, metadata: { name: contact.name },
  }, tx);
  return { ok: true, value: contact };
}

/** Shared update used by the HTTP route and the agent tool executor. */
export async function updateContact(input: {
  businessId: string;
  actor: Actor;
  id: string;
  firstName?: unknown;
  lastName?: unknown;
  phone?: unknown;
  note?: unknown;
}, tx?: Prisma.TransactionClient): Promise<ServiceResult<ContactRow>> {
  const { businessId, actor, id } = input;
  const db = tx ?? prisma;
  const existing = await db.contact.findFirst({ where: { id, businessId } });
  if (!existing) return reject(404, "contact not found");

  const data: { firstName?: string; lastName?: string | null; name?: string; phone?: string; note?: string | null } = {};
  if (input.firstName !== undefined) {
    const firstName = parseName(input.firstName);
    if (firstName === null) {
      return reject(400, "firstName must be 1-100 characters", undefined, "firstName");
    }
    data.firstName = firstName;
  }
  if (input.lastName !== undefined) {
    const lastName = parseLastName(input.lastName);
    if (!lastName.ok) {
      return reject(400, "lastName must be at most 100 characters", undefined, "lastName");
    }
    data.lastName = lastName.value;
  }
  if (data.firstName !== undefined || data.lastName !== undefined) {
    const effectiveFirst = data.firstName ?? existing.firstName;
    const effectiveLast = data.lastName !== undefined ? data.lastName : existing.lastName;
    data.name = displayName(effectiveFirst, effectiveLast);
  }
  if (input.phone !== undefined) {
    const phone = parsePhone(input.phone);
    if (phone === null) {
      return reject(400, "invalid phone", "invalid_e164", "phone");
    }
    const taken = await db.contact.findFirst({ where: { businessId, phone, id: { not: id } } });
    if (taken) return reject(409, "phone already in use", "phone_taken", "phone");
    data.phone = phone;
  }
  if (input.note !== undefined) {
    data.note = typeof input.note === "string" ? input.note.trim() || null : null;
  }
  if (Object.keys(data).length === 0) {
    return reject(400, "no fields to update", "empty_update");
  }

  try {
    const contact = await db.contact.update({ where: { id, businessId }, data });
    await recordActivity({
      businessId, eventType: "contact.updated", actorType: actor.kind, actorId: actor.id,
      entityType: "contact", entityId: contact.id, metadata: { name: contact.name },
    }, tx);
    return { ok: true, value: contact };
  } catch (e) {
    if ((e as { code?: string }).code === "P2025") return reject(404, "contact not found");
    throw e;
  }
}
