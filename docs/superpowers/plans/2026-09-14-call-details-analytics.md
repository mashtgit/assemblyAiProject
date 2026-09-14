# Call details + Analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Save `fromCountry`, `callerName`, `cost`/`costUnit` on every `Call` row and show per-direction call logs in `/dashboard/analytics`.

**Architecture:** Pure helpers in `backend/src/twilio/callDetails.ts` (unit-tested, no DB) + two fetchers in `backend/src/twilio/client.ts` (fetch-mocked) + thin wiring in the existing voice/status handlers (fire-and-forget, never blocks Twilio) + direction filter on `GET /api/calls` + tabbed table in `Analytics.tsx`.

**Tech Stack:** Fastify + Prisma + Postgres (backend, vitest), React 19 + Vite + Tailwind v4 (frontend, build-verified, no frontend test runner).

**Repo rule (overrides default commit rhythm):** Do NOT commit until the user explicitly asks. No `git add`, no `git commit` in any task. Leave changes uncommitted and report `git status` at the end.

**Spec:** `docs/superpowers/specs/2026-09-14-call-details-analytics-design.md`

---

## File map

| File | Change |
|---|---|
| `backend/prisma/schema.prisma` | `Call` += `fromCountry`, `callerName`, `cost`, `costUnit` (all `String?`) |
| `backend/src/twilio/callDetails.ts` | NEW: `normalizeOptParam`, `isNanp`, `shouldLookupCallerName`, `parseCallPrice`, `parseDirectionParam` |
| `backend/test/callDetails.test.ts` | NEW: unit tests for the above |
| `backend/src/twilio/client.ts` | ADD: `fetchCallPrice`, `fetchCallerName` (+ `CallPrice` interface) |
| `backend/test/twilio.client.test.ts` | NEW: fetch-mock tests for both fetchers |
| `backend/src/routes/twilioMedia.routes.ts` | Voice handler: read + write country/caller in all 3 creates, Lookup fallback on normal path. Status handler: fill-if-empty + price backfill with retries. `GET /api/calls`: `?direction=` filter |
| `frontend/src/lib/api.ts` | `getCalls(direction?)`, extended `CallRow` |
| `frontend/src/pages/dashboard/Analytics.tsx` | Tabs Inbound/Outbound, shared table, totals, placeholders |

New backend files import with the `.js` suffix (ESM style used across `src/`). No new dependencies.

---

### Task 1: Prisma migration — 4 columns on `Call`

**Files:**
- Modify: `backend/prisma/schema.prisma` (the `Call` model, ~lines 109-135)
- Test: none (verify via `migrate status`)

- [ ] **Step 1: Add the columns**

```prisma
  from              String
  to                String
  fromCountry       String?
  callerName        String?
  cost              String?
  costUnit          String?
  durationSeconds   Int?
```

Insert the four lines between `to` and `durationSeconds`. Nothing else in the file changes.

- [ ] **Step 2: Apply the migration**

Run (from repo root; `backend/.env` already points at the Railway TCP proxy):

```bash
npm --prefix backend run db:migrate -- --name add_call_details_country_caller_cost
```

Expected: `Applying migration ..._add_call_details_country_caller_cost` + `prisma generate` success. If it fails with P1001 (can't reach DB), the TCP proxy is down — recreate it (`railway tcp-proxy create --service Postgres --port 5432`, update `backend/.env` `DATABASE_URL`, do NOT touch the prod reference variable) and retry. Never edit `migration.sql` by hand with PowerShell `Set-Content` (writes UTF-16; corrupts the file).

- [ ] **Step 3: Verify clean status**

```bash
npx --prefix backend prisma migrate status
```

Expected: `Database schema is up to date!`

---

### Task 2: Pure helpers — `callDetails.ts` (TDD)

**Files:**
- Create: `backend/src/twilio/callDetails.ts`
- Test: `backend/test/callDetails.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import {
  normalizeOptParam,
  isNanp,
  shouldLookupCallerName,
  parseCallPrice,
  parseDirectionParam,
} from "../src/twilio/callDetails.js";

describe("normalizeOptParam", () => {
  it("trims and returns non-empty strings", () => {
    expect(normalizeOptParam("  US ")).toBe("US");
  });
  it("maps undefined, null, empty and whitespace-only to null", () => {
    expect(normalizeOptParam(undefined)).toBeNull();
    expect(normalizeOptParam(null)).toBeNull();
    expect(normalizeOptParam("")).toBeNull();
    expect(normalizeOptParam("   ")).toBeNull();
  });
});

describe("isNanp", () => {
  it("accepts +1 NANP numbers", () => {
    expect(isNanp("+14143386255")).toBe(true);
  });
  it("rejects non-NANP and garbage", () => {
    expect(isNanp("+995555123456")).toBe(false);
    expect(isNanp("")).toBe(false);
    expect(isNanp("undefined")).toBe(false);
  });
});

describe("shouldLookupCallerName", () => {
  it("is true only when name missing, flag on, NANP from", () => {
    expect(shouldLookupCallerName(null, true, "+14143386255")).toBe(true);
    expect(shouldLookupCallerName("SMITH,JOHN", true, "+14143386255")).toBe(false);
    expect(shouldLookupCallerName(null, false, "+14143386255")).toBe(false);
    expect(shouldLookupCallerName(null, true, "+995555123456")).toBe(false);
    expect(shouldLookupCallerName(null, true, "")).toBe(false);
  });
});

describe("parseCallPrice", () => {
  it("passes through Twilio price strings", () => {
    expect(parseCallPrice({ price: "-0.03000", price_unit: "USD" }))
      .toEqual({ cost: "-0.03000", costUnit: "USD" });
  });
  it("returns null when price is missing (call too fresh)", () => {
    expect(parseCallPrice({ price: null, price_unit: "USD" })).toBeNull();
    expect(parseCallPrice({})).toBeNull();
  });
});

describe("parseDirectionParam", () => {
  it("accepts inbound/outbound and defaults missing to all", () => {
    expect(parseDirectionParam(undefined)).toBe("all");
    expect(parseDirectionParam("inbound")).toBe("inbound");
    expect(parseDirectionParam("outbound")).toBe("outbound");
  });
  it("throws with code invalid_direction on anything else", () => {
    try { parseDirectionParam("sideways"); expect.unreachable(); }
    catch (e) {
      expect((e as { code?: string }).code).toBe("invalid_direction");
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix backend test -- test/callDetails.test.ts`
Expected: FAIL with `Failed to load ... callDetails.ts` (file does not exist yet).

- [ ] **Step 3: Write minimal implementation**

```ts
export function normalizeOptParam(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

// ponytail: CNAM coverage is US-only (NANP = +1...); skip Lookup for the rest without a request.
export function isNanp(e164: string): boolean {
  return /^\+1\d{7,14}$/.test(e164);
}

export function shouldLookupCallerName(
  callerName: string | null,
  callerNameLookupFlag: boolean,
  fromE164: string,
): boolean {
  return callerName === null && callerNameLookupFlag === true && isNanp(fromE164);
}

export function parseCallPrice(data: { price?: unknown; price_unit?: unknown }): {
  cost: string; costUnit: string | null;
} | null {
  if (typeof data.price !== "string" || data.price === "") return null;
  return {
    cost: data.price,
    costUnit: typeof data.price_unit === "string" && data.price_unit !== "" ? data.price_unit : null,
  };
}

export type DirectionFilter = "all" | "inbound" | "outbound";

export function parseDirectionParam(v: unknown): DirectionFilter {
  if (v === undefined || v === null || v === "") return "all";
  if (v === "inbound" || v === "outbound") return v;
  const err = new Error(`invalid direction: ${String(v)}`) as Error & { code?: string };
  err.code = "invalid_direction";
  throw err;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix backend test -- test/callDetails.test.ts`
Expected: all tests PASS (backend suite has no DB dependency).

---

### Task 3: Twilio fetchers — `fetchCallPrice` + `fetchCallerName` (TDD)

**Files:**
- Modify: `backend/src/twilio/client.ts` (append; `basicAuthHeader` and `TwilioApiError` are reused as-is)
- Test: `backend/test/twilio.client.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCallPrice, fetchCallerName } from "../src/twilio/client.js";

const SID = "AC" + "a".repeat(32);
const TOKEN = "0".repeat(32);

describe("fetchCallPrice", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("GETs the Call resource and returns price fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ price: "-0.03000", price_unit: "USD", duration: "15" }),
      { status: 200 },
    ));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    const out = await fetchCallPrice(cfg, SID, TOKEN, "CA" + "b".repeat(32));
    expect(fetchMock.mock.calls[0][0]).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls/CAb${"b".repeat(31)}.json`,
    );
    expect(out).toEqual({ price: "-0.03000", priceUnit: "USD", duration: "15" });
  });

  it("returns null price when Twilio has none yet", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ price: null, price_unit: null, duration: "0" }),
      { status: 200 },
    )) as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    const out = await fetchCallPrice(cfg, SID, TOKEN, "CA" + "b".repeat(32));
    expect(out.price).toBeNull();
  });

  it("throws TwilioApiError with status on 401", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ code: 20003, message: "Authenticate" }),
      { status: 401 },
    )) as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    await expect(fetchCallPrice(cfg, SID, TOKEN, "CA" + "b".repeat(32)))
      .rejects.toMatchObject({ status: 401 });
  });
});

describe("fetchCallerName", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("GETs Lookup v2 with Fields=caller_name and returns the nested name", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ caller_name: { caller_name: "Sergio Suarez", caller_type: "CONSUMER", error_code: null } }),
      { status: 200 },
    ));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const out = await fetchCallerName({} as never, SID, TOKEN, "+14159929960");
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://lookups.twilio.com/v2/PhoneNumbers/%2B14159929960?Fields=caller_name",
    );
    expect(out).toBe("Sergio Suarez");
  });

  it("returns null when caller_name block is null", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ caller_name: null }),
      { status: 200 },
    )) as unknown as typeof fetch;
    const out = await fetchCallerName({} as never, SID, TOKEN, "+442071234567");
    expect(out).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --prefix backend test -- test/twilio.client.test.ts`
Expected: FAIL with `fetchCallPrice is not a function` (or import error).

- [ ] **Step 3: Write minimal implementation** (append to `backend/src/twilio/client.ts`)

```ts
export interface CallPrice {
  price: string | null;
  priceUnit: string | null;
  duration: string | null;
}

export async function fetchCallPrice(
  cfg: Config, accountSid: string, authToken: string, callSid: string,
): Promise<CallPrice> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/Calls/${callSid}.json`;
  const res = await fetch(url, { headers: { authorization: basicAuthHeader(accountSid, authToken) } });
  if (!res.ok) {
    const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `twilio ${res.status}`);
  }
  const d = await res.json() as { price?: unknown; price_unit?: unknown; duration?: unknown };
  return {
    price: typeof d.price === "string" ? d.price : null,
    priceUnit: typeof d.price_unit === "string" ? d.price_unit : null,
    duration: typeof d.duration === "string" ? d.duration : null,
  };
}

export async function fetchCallerName(
  _cfg: Config, accountSid: string, authToken: string, e164: string,
): Promise<string | null> {
  // ponytail: Lookup v2 is a fixed host, not twilioApiBase (no EU variant for v2 lookup documented).
  const url = `https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(e164)}?Fields=caller_name`;
  const res = await fetch(url, { headers: { authorization: basicAuthHeader(accountSid, authToken) } });
  if (!res.ok) {
    const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `twilio ${res.status}`);
  }
  const d = await res.json() as { caller_name?: { caller_name?: unknown } | null };
  const name = d.caller_name?.caller_name;
  return typeof name === "string" && name.trim() !== "" ? name : null;
}
```

`_cfg` is intentionally unused (keeps the `(cfg, sid, token, …)` signature symmetrical with the other fetchers for the call sites).

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --prefix backend test -- test/twilio.client.test.ts`
Expected: PASS.

---

### Task 4: Voice handler — write country + caller, trigger Lookup fallback

**Files:**
- Modify: `backend/src/routes/twilioMedia.routes.ts`
  - imports: add `normalizeOptParam, shouldLookupCallerName` from `../twilio/callDetails.js`, `fetchCallerName` from `../twilio/client.js`, `decrypt` from `../utils/crypto.js`
  - `handleTwilioVoice`: parse + write in all three `call.create` sites; Lookup fallback on the normal in-progress path only
- Test: none new (DB-bound; verified via `tsc` + non-prod `debug/twilio-hits` on a real/dev call)

- [ ] **Step 1: Parse the two new params (next to the existing From/To parsing, ~lines 40-47)**

```ts
const fromCountry = normalizeOptParam(body?.FromCountry ?? query?.FromCountry);
const callerName = normalizeOptParam(body?.CallerName ?? query?.CallerName);
```

`normalizeOptParam` accepts `unknown`, so no `String(...)` cast is needed (avoids the `"undefined"`-string trap of the From/To lines — do not touch those lines).

- [ ] **Step 2: Add both fields to all three `call.create` data objects**

```ts
fromCountry,
callerName,
```

The three sites: `status: "no-agent"` (~line 84), `status: "busy-forwarded"` (~line 110), `status: "in-progress"` (~line 135). Same two lines in each; `from`/`to` handling is untouched.

- [ ] **Step 3: Lookup fallback after the normal-path create (~line 147, before the `streamUrl` line)**

```ts
// ponytail: CNAM dip result usually arrives as CallerName in the webhook;
// Lookup v2 is only the fallback when the flag is on but the name came back empty (US/NANP only).
if (shouldLookupCallerName(callerName, pn?.callerNameLookup ?? false, fromNorm)) {
  void (async () => {
    try {
      const acc = await prisma.twilioAccount.findUnique({ where: { userId: agent.userId } });
      if (!acc) return;
      const name = await fetchCallerName(
        config, acc.accountSid, decrypt(acc.authTokenEnc, config.sessionSecret), fromNorm,
      );
      if (name) await prisma.call.update({ where: { id: call.id }, data: { callerName: name } });
    } catch (e) {
      app.log.warn({ callId: call.id, err: String(e) }, "caller name lookup failed");
    }
  })();
}
```

Deliberately NOT on the no-agent / busy-forwarded paths (no agent context there; keep it minimal).

- [ ] **Step 4: Typecheck**

Run: `npm --prefix backend run build`
Expected: `prisma generate` + `tsc` clean, no errors.

---

### Task 5: Status handler — fill-if-empty + price backfill with retries

**Files:**
- Modify: `backend/src/routes/twilioMedia.routes.ts` (`handleTwilioStatus`, ~lines 164-185)
- Test: none new (DB-bound; price mapping already covered in Tasks 2-3)

- [ ] **Step 1: Rewrite the terminal-status block as read-then-patch**

Replace:

```ts
await prisma.call.updateMany({ where: { twilioCallSid: callSid }, data: { status, durationSeconds: duration } });
```

with:

```ts
const existing = await prisma.call.findFirst({ where: { twilioCallSid: callSid } });
if (!existing) { reply.type("text/xml"); return twimlResponse(""); }
const patch: Record<string, unknown> = { status, durationSeconds: duration };
// ponytail: status callback repeats geo/CNAM params — only fill gaps, never overwrite voice-time values.
const statusCountry = normalizeOptParam(b?.FromCountry);
const statusCaller = normalizeOptParam(b?.CallerName);
if (!existing.fromCountry && statusCountry) patch.fromCountry = statusCountry;
if (!existing.callerName && statusCaller) patch.callerName = statusCaller;
await prisma.call.update({ where: { id: existing.id }, data: patch });
// ponytail: price is absent from webhooks — lazy backfill from the Call Resource, never blocking the 200.
if (!existing.cost) backfillCallCost(app, config, existing.id, existing.userId, callSid, 0);
```

`backfillCallCost` is fire-and-forget (no `await`).

- [ ] **Step 2: Add the `backfillCallCost` helper above `handleTwilioStatus`**

Imports to add: `fetchCallPrice` (extend the existing `../twilio/client.js` import if one exists in this file — it does not, so add a new import line), `parseCallPrice` (extend the `callDetails.js` import from Task 4), `decrypt` (already imported in Task 4).

```ts
// ponytail: in-memory retries only (30s, 5min). A restart between call end and backfill
// leaves cost NULL — acceptable per spec; a future backfill script can cover WHERE cost IS NULL.
function backfillCallCost(
  app: import("fastify").FastifyInstance,
  config: Config,
  callId: string,
  userId: string,
  callSid: string,
  attempt: number,
): void {
  const delays = [0, 30_000, 300_000];
  const run = async () => {
    try {
      const acc = await prisma.twilioAccount.findUnique({ where: { userId } });
      if (!acc) return;
      const data = await fetchCallPrice(
        config, acc.accountSid, decrypt(acc.authTokenEnc, config.sessionSecret), callSid,
      );
      const parsed = parseCallPrice(data);
      if (parsed) {
        await prisma.call.update({
          where: { id: callId }, data: { cost: parsed.cost, costUnit: parsed.costUnit },
        });
        return;
      }
      if (attempt + 1 < delays.length) scheduleNext();
      else app.log.warn({ callId, callSid }, "call price still null after retries");
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
        app.log.warn({ callId, callSid, err: String(e) }, "call price fetch refused, not retrying");
        return;
      }
      if (attempt + 1 < delays.length) scheduleNext();
      else app.log.warn({ callId, callSid, err: String(e) }, "call price fetch failed after retries");
    }
  };
  const scheduleNext = () => {
    const t = setTimeout(() => backfillCallCost(app, config, callId, userId, callSid, attempt + 1), delays[attempt + 1]);
    if (typeof (t as unknown as { unref?: unknown }).unref === "function") {
      (t as unknown as { unref: () => void }).unref();
    }
  };
  // ponytail: the first call runs now (delays[0] = 0 documents that); delayed invocations
  // re-enter here after their timeout and must also run — hence unconditional.
  void run();
}
```

Wait — bug: `scheduleNext` uses `delays[attempt + 1]` but is called from `run()` of the current attempt, so the delay indexed by `attempt + 1` is correct, and the recursive call passes `attempt + 1`. Trace: attempt=0 runs now; on null → scheduleNext uses delays[1]=30s → recursion attempt=1, which calls `run()` immediately?? No — look: the recursive call happens inside `setTimeout`, invoking `backfillCallCost(..., attempt+1)` whose `attempt !== 0`, so it skips `void run()` and... never runs! Fix: at the end, `if (attempt === 0) void run(); else void run();` — i.e. always run. The attempt-0 fast path and delayed attempts both must execute `run()`. Correct ending:

```ts
  void run();
```

The initial call runs immediately; delayed invocations run after their timeout. (The `delays[0] = 0` entry documents the immediate first attempt.) Use exactly this — no `if (attempt === 0)` branch.

- [ ] **Step 3: Typecheck + full backend suite**

Run: `npm --prefix backend run build`
Expected: clean.

Run: `npm --prefix backend test`
Expected: all suites pass (existing 56 + new callDetails + new twilio.client tests).

---

### Task 6: `GET /api/calls` — `?direction=` filter

**Files:**
- Modify: `backend/src/routes/twilioMedia.routes.ts` (`GET /api/calls`, ~lines 496-503)
- Test: covered by `parseDirectionParam` (Task 2); route shape verified via `tsc`

- [ ] **Step 1: Apply the filter**

Replace:

```ts
const agentId = url.searchParams.get("agentId");
const where: Record<string, unknown> = { userId: req.userId! };
if (agentId) where.agentId = agentId;
```

with:

```ts
const agentId = url.searchParams.get("agentId");
const direction = parseDirectionParam(url.searchParams.get("direction"));
const where: Record<string, unknown> = { userId: req.userId! };
if (agentId) where.agentId = agentId;
if (direction !== "all") where.direction = direction;
```

And wrap the handler body so an invalid value returns 400 instead of 500:

```ts
app.get("/api/calls", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let direction: DirectionFilter;
  try {
    direction = parseDirectionParam(url.searchParams.get("direction"));
  } catch {
    return reply.code(400).send({ error: "invalid direction (expected inbound|outbound)", code: "invalid_direction" });
  }
  const agentId = url.searchParams.get("agentId");
  const where: Record<string, unknown> = { userId: req.userId! };
  if (agentId) where.agentId = agentId;
  if (direction !== "all") where.direction = direction;
  const calls = await prisma.call.findMany({ where: where as never, orderBy: { createdAt: "desc" }, take: 50, include: { agent: { select: { name: true } } } });
  return { calls };
});
```

Import `parseDirectionParam` and the `DirectionFilter` type (extend the Task 4 `callDetails.js` import). New columns ride along automatically — `findMany` returns full rows.

- [ ] **Step 2: Typecheck**

Run: `npm --prefix backend run build`
Expected: clean.

---

### Task 7: Frontend — `CallRow` + Analytics tabs/table

**Files:**
- Modify: `frontend/src/lib/api.ts` (`getCalls`, `CallRow`)
- Modify: `frontend/src/pages/dashboard/Analytics.tsx` (full rewrite of the placeholder)
- Test: none (no frontend runner; verify with `npm --prefix frontend run build` = `tsc -b && vite build`)

- [ ] **Step 1: Extend the API client**

Replace:

```ts
getCalls: (agentId?: string) => request<{ calls: CallRow[] }>(`/api/calls${agentId ? `?agentId=${agentId}` : ""}`),
```

with:

```ts
getCalls: (direction?: "inbound" | "outbound", agentId?: string) => {
  const q = new URLSearchParams();
  if (direction) q.set("direction", direction);
  if (agentId) q.set("agentId", agentId);
  const qs = q.toString();
  return request<{ calls: CallRow[] }>(`/api/calls${qs ? `?${qs}` : ""}`);
},
```

Replace the `CallRow` type with:

```ts
export type CallRow = {
  id: string;
  from: string;
  to: string;
  fromCountry: string | null;
  callerName: string | null;
  cost: string | null;
  costUnit: string | null;
  durationSeconds: number | null;
  transcriptText: string | null;
  status: string;
  direction: string;
  createdAt: string;
  agent?: { name: string } | null;
};
```

- [ ] **Step 2: Rewrite `Analytics.tsx`**

```tsx
import { useEffect, useState } from "react";
import { api, type CallRow } from "../../lib/api";

type Tab = "inbound" | "outbound";

function formatCost(cost: string | null, unit: string | null): string {
  if (!cost) return "—";
  const n = Math.abs(parseFloat(cost));
  if (Number.isNaN(n)) return "—";
  return unit ? `${n} ${unit}` : String(n);
}

function formatDuration(sec: number | null): string {
  if (sec === null || sec === undefined) return "—";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function Totals({ calls }: { calls: CallRow[] }) {
  const minutes = calls.reduce((a, c) => a + (c.durationSeconds ?? 0), 0) / 60;
  const byUnit = new Map<string, number>();
  for (const c of calls) {
    if (!c.cost) continue;
    const n = Math.abs(parseFloat(c.cost));
    if (Number.isNaN(n)) continue;
    byUnit.set(c.costUnit ?? "?", (byUnit.get(c.costUnit ?? "?") ?? 0) + n);
  }
  const costStr = byUnit.size === 0
    ? "—"
    : [...byUnit.entries()].map(([u, v]) => `${Math.round(v * 100000) / 100000} ${u}`).join(" + ");
  return (
    <div className="grid sm:grid-cols-3 gap-4 mb-6">
      <div className="p-4 rounded-xl border border-slate-200 bg-white">
        <p className="text-2xl font-bold">{calls.length}</p>
        <p className="text-sm text-slate-500">Total calls</p>
      </div>
      <div className="p-4 rounded-xl border border-slate-200 bg-white">
        <p className="text-2xl font-bold">{Math.round(minutes * 10) / 10}</p>
        <p className="text-sm text-slate-500">Minutes</p>
      </div>
      <div className="p-4 rounded-xl border border-slate-200 bg-white">
        <p className="text-2xl font-bold">{costStr}</p>
        <p className="text-sm text-slate-500">Total cost</p>
      </div>
    </div>
  );
}

function CallsTable({ direction }: { direction: Tab }) {
  const [calls, setCalls] = useState<CallRow[] | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    setCalls(null);
    setErr("");
    api.getCalls(direction).then(
      (r) => setCalls(r.calls),
      (e) => setErr(String((e as Error)?.message ?? e)),
    );
  }, [direction]);

  if (err) return <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>;
  if (calls === null) return <div className="p-6 text-slate-400">Loading...</div>;
  if (calls.length === 0) {
    return (
      <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center text-slate-400">
        {direction === "outbound"
          ? "No outbound calls yet. Outbound calling is coming in stage 2."
          : "No inbound calls yet. They will appear here after the first call."}
      </div>
    );
  }

  return (
    <div>
      <Totals calls={calls} />
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Date/Time</th>
                <th className="text-left px-4 py-2 font-medium">From</th>
                <th className="text-left px-4 py-2 font-medium">From Country</th>
                <th className="text-left px-4 py-2 font-medium">Caller Name</th>
                <th className="text-left px-4 py-2 font-medium">To</th>
                <th className="text-left px-4 py-2 font-medium">Duration</th>
                <th className="text-left px-4 py-2 font-medium">Cost</th>
                <th className="text-left px-4 py-2 font-medium">Status</th>
                <th className="text-left px-4 py-2 font-medium">Transcript</th>
                <th className="text-left px-4 py-2 font-medium">Recording</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((c) => (
                <tr key={c.id} className="border-t border-slate-100">
                  <td className="px-4 py-2 whitespace-nowrap">{new Date(c.createdAt).toLocaleString()}</td>
                  <td className="px-4 py-2 font-mono">{c.from}</td>
                  <td className="px-4 py-2">{c.fromCountry ?? "—"}</td>
                  <td className="px-4 py-2">{c.callerName ?? "—"}</td>
                  <td className="px-4 py-2 font-mono">{c.to}</td>
                  <td className="px-4 py-2">{formatDuration(c.durationSeconds)}</td>
                  <td className="px-4 py-2">{formatCost(c.cost, c.costUnit)}</td>
                  <td className="px-4 py-2">{c.status}</td>
                  <td className="px-4 py-2 text-slate-400" title="Transcript fetching ships in a follow-up task">— soon</td>
                  <td className="px-4 py-2 text-slate-400" title="Recording download ships in a follow-up task">— soon</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default function Analytics() {
  const [tab, setTab] = useState<Tab>("inbound");
  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Analytics</h1>
      <div className="flex gap-2 mb-6">
        {(["inbound", "outbound"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-lg text-sm font-medium capitalize ${
              tab === t ? "bg-slate-900 text-white" : "bg-white border border-slate-200 text-slate-600"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      <CallsTable key={tab} direction={tab} />
    </div>
  );
}
```

Notes: `formatCost` shows the absolute value because Twilio sends charges negative (e.g. `"-0.03000"` → `0.03 USD`). `parseFloat` is display-only; raw strings stay untouched in the DB. Totals group by currency in case units ever mix. Check the dashboard layout convention for tabs first — if `DashboardLayout` or sibling pages already have a tab pattern, match it instead of the buttons above.

- [ ] **Step 3: Build the frontend**

Run: `npm --prefix frontend run build`
Expected: `tsc -b` clean + `vite build` success (compare bundle size with the last known ~288 kB gzip ~88 kB; a small growth from one page is fine).

---

### Task 8: Full verification + graph refresh

- [ ] **Step 1: Backend suite + typechecks**

Run: `npm --prefix backend test`
Expected: all suites green (existing + `callDetails` + `twilio.client`).

Run: `npx --prefix backend prisma migrate status`
Expected: `Database schema is up to date!`

- [ ] **Step 2: Manual smoke (dev, non-prod)**

  1. `npm --prefix backend run dev`, place or simulate an incoming call to a test number.
  2. `GET /debug/twilio-hits` — confirm the raw body contains `FromCountry` (and `CallerName` when the number's CNAM flag is on).
  3. `GET /debug/calls` — confirm the newest row has `fromCountry` (+ `callerName` when applicable).
  4. After the call ends, wait ~1 min, re-check the row: `cost`/`costUnit` filled. Watch backend logs for `call price ...` warnings (expected once on rows with no price yet, then silence).
  5. `GET /api/calls?direction=inbound` (authed) returns rows; `?direction=sideways` returns 400 `invalid_direction`.

- [ ] **Step 3: Refresh the knowledge graph**

Run: `graphify update .`
Expected: node/edge counts grow; no errors (AST-only, no API cost).

- [ ] **Step 4: Report**

Reply with `git status --short`, the new migration name, test counts, and the manual-smoke results. Do NOT commit or push — the user commits explicitly.
