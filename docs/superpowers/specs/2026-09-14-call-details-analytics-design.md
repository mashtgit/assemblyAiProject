# Design: enriched Call logging (From Country, Cost, Caller Name) + Analytics inbound/outbound

Date: 2026-09-14. Approach approved by user: **A+C** (webhook-direct + lazy price backfill + Lookup v2 fallback for caller name).

## 1. Goal

After every incoming call the `Call` row must contain, in addition to `status/from/to/durationSeconds`:
- `fromCountry` — caller country, free, no extra API (Twilio sends `FromCountry` in the voice webhook).
- `cost` + `costUnit` — call price. Not present in any webhook; fetched lazily from the Call Resource.
- `callerName` — only when the destination number has CNAM enabled (the existing checkbox in `/dashboard/numbers` = `VoiceCallerIdLookup=true`). Twilio then sends `CallerName` in the voice webhook; if empty, fall back to Lookup v2 (paid, US-only).

`/dashboard/analytics` gets two sections (tabs) — Inbound / Outbound — each a detailed call log: date/time, from, from country, caller name, to, duration, cost, status, transcript, recording. Transcript + recording columns are placeholders (dash + "soon"): fetching them is a separate future task; the DB fields (`transcriptText`, `recordingR2Key`, `audioUrlTransient`, `timelineJson`) already exist.

Outbound tab will be empty until outbound calling is implemented (`Outbound.tsx` is currently a stage-2 placeholder; backend only creates `direction="inbound"` rows). Same layout, empty state text.

## 2. Data model (Prisma migration `add_call_details_country_caller_cost`)

```prisma
model Call {
  // ... existing ...
  fromCountry String?  // as sent by Twilio, e.g. "US"
  callerName  String?  // raw CallerName / Lookup v2 caller_name.caller_name
  cost        String?  // raw Twilio price string, e.g. "-0.03000" (string to keep precision)
  costUnit    String?  // e.g. "USD"
}
```

No retry-state columns by design. Retry state is in-memory only; a backend restart between call end and price backfill means price stays NULL (documented limitation; a future backfill script over `WHERE cost IS NULL AND status='completed'` can fill gaps — same pattern as `scripts/`).

## 3. `POST /twilio/voice` — synchronous writes, zero new requests

Read `FromCountry` and `CallerName` from the form body (with the same query-fallback style as existing `From`/`To` parsing), empty string → NULL. Write into all three `call.create` sites (no-agent, busy-forwarded, in-progress).

Do NOT gate on `pn.callerNameLookup`: if Twilio sent a name, saving it is truthful; when the flag is off Twilio simply won't send it.

## 4. `POST /twilio/status` — fill-if-empty + fire-and-forget enrichment

Existing terminal-status update (status + `durationSeconds`) stays. Additionally, from the status body, fill `fromCountry`/`callerName` only when the row still has NULL (never overwrite voice-time values with empty). Reply to Twilio immediately; all enrichment below runs un-awaited inside try/catch with `app.log.warn` — the webhook path must never fail because of enrichment.

### 4a. Price backfill (part A)

On terminal status, resolve creds via `call.userId → TwilioAccount` + `decrypt(enc, config.sessionSecret)` (same as `twilio.routes.ts`), then:

```
GET {twilioApiBase}/2010-04-01/Accounts/{sid}/Calls/{CallSid}.json  (Basic sid:token)
→ { price: "-0.03000" | null, price_unit: "USD", duration: "15" }
```

Write `cost=price`, `costUnit=price_unit` when non-null. When `price === null` (call too fresh), retry via `setTimeout` at 30s and 5min, then give up. No retry on 4xx (except 429 → one retry); network/5xx follow the same 2-retry schedule. 404 (unknown CallSid, e.g. debug rows) → give up silently.

### 4b. Caller-name Lookup v2 fallback (part C, lives in `handleTwilioVoice`)

Trigger at voice-webhook time (the number flag + From are known there, no extra DB read), fire-and-forget `prisma.call.update({ where: { id } })` on result. Conditions, ALL required:
1. `callerName` from webhook empty,
2. `pn.callerNameLookup === true`,
3. `From` matches NANP (`+1…`) — CNAM coverage is US-only and Twilio bills even empty US answers, so non-US numbers are skipped without a request.

```
GET https://lookups.twilio.com/v2/PhoneNumbers/{urlEncoded From}?Fields=caller_name  (Basic sid:token)
→ { caller_name: { caller_name: "Sergio Suarez", caller_type: "CONSUMER", error_code: null } | null }
```

Write `caller_name.caller_name` when non-null. NULL (incl. non-US, which Twilio does not bill) → leave NULL, no retries (money already spent).

Billing note: each inbound call with the flag on and an empty webhook name costs one Lookup request. If empty-name rates turn out high, revisit (e.g. cache per From number).

## 5. `GET /api/calls` — direction filter

Add `?direction=inbound|outbound` (invalid value → 400 `{ error, code: "invalid_direction" }`; absent → all, backwards compatible). Keep `take 50`, `orderBy createdAt desc`, `agent` name include. New columns ride along automatically.

## 6. Analytics UI (`Analytics.tsx`)

Tabs Inbound / Outbound → one shared `<CallsTable direction>` fetching `/api/calls?direction=…`. Columns: Date/Time, From, From Country, Caller Name, To, Duration, Cost, Status, Transcript, Recording. Missing values → em-dash; transcript/recording cells additionally "soon" hint. Header totals per tab: total calls, total minutes, total cost (parse `cost` floats; group sums by `costUnit` in case of mixed currencies — in practice one; display absolute value since Twilio sends charges negative). Outbound tab: empty-state text until outbound exists. Extend frontend `CallRow` type with `fromCountry, callerName, cost, costUnit, durationSeconds, transcriptText, status, direction, createdAt`.

## 7. Error handling & observability

- Enrichment never throws into webhook handlers; failures → `app.log.warn` (visible in Railway logs).
- 401 on stored creds → log + give up (user must re-save SID/token; no auto-action).
- `debug/twilio-hits` (non-prod) already captures raw bodies → manual verification that `FromCountry`/`CallerName` arrive.
- No PII beyond what Twilio sends; `callerName` is caller-provided CNAM data, stored per-row like `from`.

## 8. Verification

- `vitest`: param normalization (empty → NULL), price-response mapping incl. null-price, no-retry on 4xx, `GET /api/calls?direction=` filter via `app.inject` (valid/invalid/absent).
- Manual: real incoming call → row has country + caller (flag on); price appears within minutes; flag off → NULLs + no Lookup request in logs.
- `tsc` clean both sides, `vite build` ok, `graphify update .` after code changes.
- Migration applied locally via TCP proxy (`npx prisma migrate dev`) and to prod via `migrate deploy` on Railway deploy (existing flow).

## 9. Non-goals (explicit)

- Transcript fetching and recording download/storage → separate future task (columns are placeholders).
- Outbound calling itself → separate task; only the empty tab + direction filter are built here.
- Backfill script for historic rows, pagination beyond 50, per-number cost breakdowns, currency conversion.
- Subaccounts / EU host changes — existing `twilioApiBase` config is reused as-is.
