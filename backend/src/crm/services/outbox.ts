import type { Prisma } from "@prisma/client";
import { prisma } from "../../db/client.js";

export type OutboxEnqueue = {
  businessId?: string | null;
  topic: string;
  payload: Record<string, unknown>;
};

/**
 * Enqueues an external side effect (Twilio/SMS/email). MUST be called with the
 * transaction client of the mutation it belongs to, so the event and the
 * mutation commit or roll back together.
 */
export async function enqueueOutbox(tx: Prisma.TransactionClient, input: OutboxEnqueue): Promise<void> {
  await tx.outboxEvent.create({
    data: {
      businessId: input.businessId ?? null,
      topic: input.topic,
      payload: input.payload as Prisma.InputJsonObject,
      status: "pending",
      attempts: 0,
      nextAttemptAt: new Date(),
    },
  });
}

// Linear backoff: 1 minute per attempt number.
const RETRY_BACKOFF_MS = 60_000;

/**
 * Runs one delivery attempt and persists its outcome (attempts, lastError,
 * nextAttemptAt) BEFORE rethrowing, so retries have durable state.
 *
 * Delivery is at-least-once: exactly-once external delivery is NOT
 * guaranteed — rely on the provider's idempotency where supported.
 */
export async function runOutboxAttempt(id: string, deliver: () => Promise<void>): Promise<void> {
  const event = await prisma.outboxEvent.findUnique({ where: { id } });
  if (!event) throw new Error(`outbox event ${id} not found`);
  try {
    await deliver();
  } catch (e) {
    const attempts = event.attempts + 1;
    await prisma.outboxEvent.update({
      where: { id },
      data: {
        attempts,
        lastError: e instanceof Error ? e.message : String(e),
        status: "pending",
        nextAttemptAt: new Date(Date.now() + RETRY_BACKOFF_MS * attempts),
      },
    });
    throw e;
  }
  await prisma.outboxEvent.update({
    where: { id },
    data: { status: "delivered", attempts: event.attempts + 1, lastError: null },
  });
}
