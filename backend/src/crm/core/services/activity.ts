import type { Prisma } from "@prisma/client";
import { prisma } from "../../../db/client.js";

export type ActivityActorType = "user" | "agent" | "system" | "customer" | "ambiguous";

export type ActivityInput = {
  businessId: string;
  eventType: string;
  actorType: ActivityActorType;
  actorId?: string;
  entityType: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
};

const SECRET_KEYS = /(transcript|secret|token|password)/i;

// Top-level only: secrets/transcripts must never be copied into the journal.
export function sanitize(metadata: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (value !== undefined && !SECRET_KEYS.test(key)) clean[key] = value;
  }
  return clean;
}

/**
 * Best-effort journal write: a failed insert must never break (or roll back)
 * the mutation that produced the event, so errors are swallowed here.
 * Inside a caller transaction the insert is confined to a savepoint: a DB-side
 * failure aborts the transaction, and without the savepoint the caller's
 * COMMIT silently becomes a ROLLBACK while the caller still reports success.
 */
export async function recordActivity(input: ActivityInput, tx?: Prisma.TransactionClient): Promise<void> {
  const db = tx ?? prisma;
  try {
    if (tx) await tx.$executeRawUnsafe("SAVEPOINT record_activity");
    await db.activity.create({
      data: {
        businessId: input.businessId,
        eventType: input.eventType,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        metadata: sanitize(input.metadata) as Prisma.InputJsonObject | undefined,
      },
    });
    if (tx) await tx.$executeRawUnsafe("RELEASE SAVEPOINT record_activity");
  } catch (e) {
    if (tx) {
      try {
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT record_activity");
      } catch { /* transaction already gone; the warning below is the record */ }
    }
    // best-effort: losing a journal row beats losing the mutation — but never silently
    console.warn(JSON.stringify({
      event: "recordActivity_failed",
      eventType: input.eventType,
      businessId: input.businessId,
      error: String(e),
    }));
  }
}
