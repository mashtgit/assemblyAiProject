import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/client.js";
import { normalizeE164 } from "../../validators/twilio.js";
import { recordActivity } from "./activity.js";
import type { Actor } from "./authorization.js";
import { reject, type ServiceResult } from "./service-result.js";

export function parseName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  return name.length >= 1 && name.length <= 100 ? name : null;
}

export function parsePhone(raw: unknown): string | null {
  try {
    return normalizeE164(typeof raw === "string" ? raw : "");
  } catch {
    return null;
  }
}

/** Shared create used by the HTTP route and the agent tool executor. */
export async function createContact(input: {
  businessId: string;
  actor: Actor;
  name: unknown;
  phone: unknown;
  note?: unknown;
}, tx?: Prisma.TransactionClient): Promise<ServiceResult<Awaited<ReturnType<typeof prisma.contact.create>>>> {
  const { businessId, actor } = input;
  const db = tx ?? prisma;
  const name = parseName(input.name);
  if (name === null) {
    return reject(400, "name must be 1-100 characters", undefined, "name");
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
  const contact = await db.contact.create({ data: { businessId, name, phone, note } });
  await recordActivity({
    businessId, eventType: "contact.created", actorType: actor.kind, actorId: actor.id,
    entityType: "contact", entityId: contact.id, metadata: { name: contact.name },
  }, tx);
  return { ok: true, value: contact };
}
