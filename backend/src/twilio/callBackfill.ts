import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { fetchCallPrice } from "./client.js";
import { parseCallPrice } from "./callDetails.js";
import { isTerminalCallStatus } from "./voiceConfigs.js";
import { resolveCredsForCall } from "./resolveCreds.js";

type Log = { warn(obj: Record<string, unknown>, msg: string): void };

// Lazy cost backfill predicate: terminal calls older than 5 min with no cost
// never got priced — refetch on next dashboard read, fire-and-forget.
export function shouldBackfillCost(
  call: { status: unknown; cost: unknown; updatedAt: Date | string; twilioCallSid: unknown },
  nowMs = Date.now(),
): boolean {
  if (call.cost != null) return false;
  if (!isTerminalCallStatus(call.status)) return false;
  if (!call.twilioCallSid) return false;
  const updated = call.updatedAt instanceof Date ? call.updatedAt.getTime() : Date.parse(call.updatedAt);
  if (Number.isNaN(updated)) return false;
  return nowMs - updated > 5 * 60_000;
}

// Lazy cost backfill: terminal calls older than 5 min with no cost never got
// priced (e.g. restart ate the in-memory retries) — refetch on next dashboard
// read, fire-and-forget.
// ponytail: delays [0, 30s, 5min]; 4xx/no-retry except 429; unref() timers.
// Module-level guard: dedupes concurrent backfill attempts for the same call so
// fetchCallPrice runs at most once per call while one is in-flight.
const inFlight = new Set<string>();

export function backfillCallCost(
  callId: string,
  callSid: string,
  attempt: number,
  config: Config,
  log: Log,
): void {
  // Guard only at attempt 0 entry; internal retries (attempt+1) pass through.
  if (attempt === 0) {
    if (inFlight.has(callId)) return;
    inFlight.add(callId);
  }
  const delays = [0, 30_000, 300_000];
  const run = async () => {
    try {
      const creds = await resolveCredsForCall(callId, config);
      if (!creds) return;
      const data = await fetchCallPrice(config, creds.accountSid, creds.authToken, callSid);
      const parsed = parseCallPrice(data);
      if (parsed) {
        await prisma.call.update({
          where: { id: callId }, data: { cost: parsed.cost, costUnit: parsed.costUnit },
        });
        return;
      }
      if (attempt + 1 < delays.length) scheduleNext();
      else log.warn({ callId, callSid }, "call price still null after retries");
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
        log.warn({ callId, callSid, err: String(e) }, "call price fetch refused, not retrying");
        return;
      }
      if (attempt + 1 < delays.length) scheduleNext();
      else log.warn({ callId, callSid, err: String(e) }, "call price fetch failed after retries");
    } finally {
      // Delete on ALL terminal outcomes (success, 4xx refusal, retries exhausted);
      // scheduleNext does not touch the set — internal retries bypass the guard.
      inFlight.delete(callId);
    }
  };
  const scheduleNext = () => {
    const t = setTimeout(() => backfillCallCost(callId, callSid, attempt + 1, config, log), delays[attempt + 1]);
    if (typeof (t as unknown as { unref?: unknown }).unref === "function") {
      (t as unknown as { unref: () => void }).unref();
    }
  };
  // ponytail: the first call runs now (delays[0] = 0); delayed invocations re-enter here.
  void run();
}
