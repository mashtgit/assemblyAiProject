import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../db/client.js";
import type { AgentRuntimeContext } from "../agent/tools/executor.js";

/** Same key + different payload for one principal/action. */
export class IdempotencyConflictError extends Error {
  readonly code = "idempotency_conflict";
  constructor() {
    super("idempotency key conflict");
    this.name = "IdempotencyConflictError";
  }
}

// Canonical payload hashing: key order must not change the hash, otherwise a
// regenerated LLM tool call would false-conflict with its own first attempt.
function stableJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (value instanceof Date) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

function hashRequest(input: Record<string, unknown>): string {
  return createHash("sha256").update(stableJson(input)).digest("hex");
}

type Scope = { principalType: string; principalId: string };

function whereKey(scope: Scope, action: string, key: string) {
  return {
    principalType_principalId_action_idempotencyKey: {
      ...scope,
      action,
      idempotencyKey: key,
    },
  };
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

// Prisma Json columns reject Date/undefined; round-trip through JSON, so a
// replayed outcome carries ISO strings where the first run had Date objects.
function toDbJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
}

function replay<T>(
  row: { requestHash: string; status: string; result: unknown },
  requestHash: string,
): { outcome: T; idempotent: boolean } {
  if (row.requestHash !== requestHash || row.status !== "completed") {
    throw new IdempotencyConflictError();
  }
  return { outcome: row.result as T, idempotent: true };
}

/**
 * Runs `fn` at most once per (principal, action, key, payload).
 *
 * The mutation and the completed idempotency row commit in ONE transaction.
 * Failure rolls everything back, so an
 * explicit retry re-executes (the retry policy for failed operations). A
 * concurrent duplicate loses the unique race (P2002) and replays the winner's
 * stored result instead of running the mutation again.
 */
export async function withIdempotency<T>(
  ctx: AgentRuntimeContext,
  action: string,
  key: string,
  input: Record<string, unknown>,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<{ outcome: T; idempotent: boolean }> {
  const scope: Scope = { principalType: ctx.principal.kind, principalId: ctx.principal.id };
  const requestHash = hashRequest(input);
  const where = whereKey(scope, action, key);

  const existing = await prisma.agentIdempotencyKey.findUnique({ where });
  if (existing) return replay<T>(existing, requestHash);

  try {
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.agentIdempotencyKey.create({
        data: { ...scope, action, idempotencyKey: key, requestHash, status: "pending" },
      });
      const result = await fn(tx);
      await tx.agentIdempotencyKey.update({
        where,
        data: { status: "completed", result: toDbJson(result) },
      });
      return result;
      // Generous timeout: the mutation may wait on the per-employee advisory
      // lock (appointments) far beyond Prisma's 5s default under contention.
    }, { timeout: 30_000, maxWait: 30_000 });
    return { outcome, idempotent: false };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const winner = await prisma.agentIdempotencyKey.findUnique({ where });
    if (!winner) throw e; // the winner rolled back; surface the original failure
    return replay<T>(winner, requestHash);
  }
}
