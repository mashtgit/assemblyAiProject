# Plan: Auto-configure Twilio webhooks (Voice + Status) + Caller Name Lookup

Дата: 2026-09-07 · Проект: `C:\Users\gel\Documents\assemblyai` (CallMax SaaS)

## Goal

Пользователь CallMax, зарегистрировав свой Twilio-аккаунт (Account SID + Auth Token) и
номера через `POST /api/phone-numbers`, **не должен** лезть в Twilio Console вручную.
Бэкенд сам:

1. проверяет, что номер реально принадлежит аккаунту пользователя;
2. выставляет `VoiceUrl = ${publicBaseUrl}/twilio/voice` и `StatusCallback = ${publicBaseUrl}/twilio/status`
   на каждом номере;
3. прокидывает флаг `CallerNameLookup` с уровня PhoneNumber (UI: чекбокс «Caller Name Lookup»
   в `dashboard/Inbound → create agent` рядом с «Record calls (OGG/Opus)» — НЕ на агенте,
   а на номере; агент читает его транзитом, чтобы не дублировать состояние).

Что НЕ делаем в этом плане (явные deferral'ы):
- Twilio Connect OAuth / subaccounts (out of scope; схема one-account-per-user остаётся).
- Outbound calls + Campaigns.
- Recordings → R2 + transcripts.
- Тесты: `// ponytail: tests deferred — add vitest fetch-mock suite when first caller hits a real edge case`.

## Context / assumptions

- Уже реализовано: Twilio account save (`/api/twilio-account`), phone-number insert (`/api/phone-numbers`,
  сейчас только regex-check), мост Twilio Media Streams ↔ AAI Voice Agent
  (`backend/src/routes/twilioMedia.routes.ts`), schema `TwilioAccount` (SID + AES-GCM-encrypted token)
  и `PhoneNumber` (с полем `twilioSid String?` — сейчас всегда `null`).
- Регион Twilio: US default (`api.twilio.com`). EU не поддерживаем.
- Webhook'и в Twilio ставятся на сам `IncomingPhoneNumber` resource (не на аккаунт).
- Auth: Basic `base64(AccountSid:AuthToken)`.
- 401/403/404/429 от Twilio пробрасываются пользователю (per-number status, не падаем целиком).
- У пользователя уже могут быть номера в БД без `twilioSid` и без наших webhooks (backfill
  делаем через явный `POST /api/phone-numbers/:id/reconfigure` — без silent auto-fix).

## Files to change / add

| File | Action | Notes |
|---|---|---|
| `backend/prisma/schema.prisma` | edit | add `callerNameLookup Boolean @default(false)` to `PhoneNumber` |
| `backend/src/config.ts` | edit | add `twilioApiBase: env.TWILIO_API_BASE ?? "https://api.twilio.com"` |
| `backend/src/twilio/client.ts` | **new** | thin Twilio REST client (fetch + Basic auth); same shape as `assemblyai/client.ts` |
| `backend/src/twilio/webhooks.ts` | **new** | pure helpers: `isOurWebhook(url, host)`, `buildWebhookPayloads(publicBaseUrl)` |
| `backend/src/routes/twilio.routes.ts` | edit | replace `POST /api/phone-numbers` body; add `POST /api/phone-numbers/:id/reconfigure` and `POST /api/phone-numbers/:id/override`; add `PUT /api/phone-numbers/:id` to toggle `callerNameLookup` |
| `backend/src/db/client.ts` | — | unchanged |
| `frontend/src/pages/dashboard/Numbers.tsx` | edit | per-row «Webhook not configured» badge + «Configure now» button; per-row «Caller Name Lookup» checkbox; on submit success show toast |
| `frontend/src/lib/api.ts` | edit | add `reconfigurePhoneNumber(id)`, `overridePhoneNumber(id)`, `updatePhoneNumber(id, body)` |
| `backend/.env.example` | edit | add commented `TWILIO_API_BASE=` |

Ничего больше не трогаем (surgical change, Operating Rule §3).

## Twilio API surface (verified via twilio-docs MCP — single source of truth)

- `GET /2010-04-01/Accounts/{AccountSid}/IncomingPhoneNumbers.json?PhoneNumber=%2B1...`
  → returns `incoming_phone_numbers[]` with `sid` (PN…), `voice_url`, `status_callback`,
  `voice_caller_id_lookup`, `friendly_name`. E.164 в query обязательно URL-encoded.
- `POST /2010-04-01/Accounts/{AccountSid}/IncomingPhoneNumbers/{Sid}.json`
  Body (form-urlencoded): `VoiceUrl`, `VoiceMethod=POST`, `StatusCallback`,
  `StatusCallbackMethod=POST`, `VoiceCallerIdLookup=true|false`.
- 404 = номер не в этом аккаунте; 401/403 = bad token; 429 = rate limit.
- Basic auth: `Authorization: Basic base64(AccountSid:AuthToken)`.

## Step-by-step plan (bite-sized, ready to execute)

Each step is independently verifiable.

### Step 1 — Schema migration

**File:** `backend/prisma/schema.prisma`
Add to `PhoneNumber`:
```prisma
callerNameLookup Boolean @default(false)
```

**Verify:** `npx prisma migrate dev --name add_caller_name_lookup` (locally; on Railway
`prisma migrate deploy` runs as pre-deploy hook — README §Deploy). After migration,
`SELECT caller_name_lookup FROM "PhoneNumber";` shows column with default `false`.

### Step 2 — Twilio REST client

**File:** `backend/src/twilio/client.ts` (new, ~80 lines)

```ts
import type { Config } from "../config.js";

export class TwilioApiError extends Error {
  constructor(public status: number, public code: number | null, message: string) {
    super(message);
  }
}

function basicAuthHeader(sid: string, token: string): string {
  return "Basic " + Buffer.from(`${sid}:${token}`).toString("base64");
}

export interface IncomingPn {
  sid: string;                    // PN...
  phoneNumber: string;            // +1...
  voiceUrl: string | null;
  statusCallback: string | null;
  voiceCallerIdLookup: boolean;
  friendlyName: string | null;
}

export async function findIncomingPhoneNumber(
  cfg: Config, accountSid: string, authToken: string, e164: string
): Promise<IncomingPn | null> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(e164)}`;
  const res = await fetch(url, { headers: { authorization: basicAuthHeader(accountSid, authToken) } });
  if (res.status === 404) return null;
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `twilio ${res.status}`);
  }
  const data = await res.json() as { incoming_phone_numbers: Array<{ sid: string; phone_number: string; voice_url: string | null; status_callback: string | null; voice_caller_id_lookup?: boolean; friendly_name: string | null }> };
  const hit = data.incoming_phone_numbers?.[0];
  if (!hit) return null;
  return {
    sid: hit.sid, phoneNumber: hit.phone_number,
    voiceUrl: hit.voice_url, statusCallback: hit.status_callback,
    voiceCallerIdLookup: Boolean(hit.voice_caller_id_lookup),
    friendlyName: hit.friendly_name,
  };
}

export interface UpdatePnInput {
  voiceUrl: string;
  statusCallback: string;
  voiceCallerIdLookup: boolean;
}

export async function updateIncomingPhoneNumber(
  cfg: Config, accountSid: string, authToken: string, pnSid: string, input: UpdatePnInput
): Promise<IncomingPn> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers/${pnSid}.json`;
  const body = new URLSearchParams({
    VoiceUrl: input.voiceUrl, VoiceMethod: "POST",
    StatusCallback: input.statusCallback, StatusCallbackMethod: "POST",
    VoiceCallerIdLookup: String(input.voiceCallerIdLookup),
  });
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: basicAuthHeader(accountSid, authToken), "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `twilio ${res.status}`);
  }
  const d = await res.json() as { sid: string; phone_number: string; voice_url: string | null; status_callback: string | null; voice_caller_id_lookup?: boolean; friendly_name: string | null };
  return { sid: d.sid, phoneNumber: d.phone_number, voiceUrl: d.voice_url, statusCallback: d.status_callback, voiceCallerIdLookup: Boolean(d.voice_caller_id_lookup), friendlyName: d.friendly_name };
}
```

No tests this round (deferred). Self-check: dev console `await import('./twilio/client.js')` imports cleanly.

### Step 3 — Webhook helpers

**File:** `backend/src/twilio/webhooks.ts` (new, ~25 lines)

```ts
import type { Config } from "../config.js";

export function buildVoiceUrl(cfg: Config): string {
  return `${cfg.publicBaseUrl}/twilio/voice`;
}
export function buildStatusUrl(cfg: Config): string {
  return `${cfg.publicBaseUrl}/twilio/status`;
}
export function isOurWebhook(url: string | null, cfg: Config): boolean {
  if (!url) return false;
  const v = buildVoiceUrl(cfg);
  const s = buildStatusUrl(cfg);
  return url === v || url === s;
}
export function isForeignWebhook(url: string | null, cfg: Config): boolean {
  if (!url) return false;
  return Boolean(url) && !isOurWebhook(url, cfg);
}
```

**Verify:** `node -e 'import("./dist/twilio/webhooks.js").then(m => console.log(m.buildVoiceUrl({publicBaseUrl:"https://x"})))'`.

### Step 4 — Replace `POST /api/phone-numbers`

**File:** `backend/src/routes/twilio.routes.ts`

New body of the route (replace the existing in-memory `for (const num of cleaned)` loop):

```ts
app.post("/api/phone-numbers", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
  // ... existing parsing of phoneNumbers list (unchanged) ...

  const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
  if (!acc) return reply.code(400).send({ error: "connect Twilio first (POST /api/twilio-account)" });

  const authToken = decrypt(acc.authTokenEnc, config.sessionSecret);
  const voiceUrl = buildVoiceUrl(config);
  const statusUrl = buildStatusUrl(config);
  const callerNameLookup = Boolean((req.body as { callerNameLookup?: boolean }).callerNameLookup);

  const results: Array<{ phoneNumber: string; status: "ok" | "skipped_duplicate" | "not_in_account" | "foreign_webhook" | "twilio_error"; pn?: string; currentVoiceUrl?: string; error?: string }> = [];

  for (const num of cleaned) {
    const existing = await prisma.phoneNumber.findFirst({ where: { userId: req.userId!, phoneNumber: num } });
    if (existing) { results.push({ phoneNumber: num, status: "skipped_duplicate", pn: existing.twilioSid ?? undefined }); continue; }

    let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
    try {
      remote = await findIncomingPhoneNumber(config, acc.accountSid, authToken, num);
    } catch (e) {
      const err = e as TwilioApiError;
      req.log.warn({ num, status: err.status, msg: err.message }, "twilio find failed");
      results.push({ phoneNumber: num, status: "twilio_error", error: err.message });
      continue;
    }
    if (!remote) { results.push({ phoneNumber: num, status: "not_in_account" }); continue; }

    if (isForeignWebhook(remote.voiceUrl, config)) {
      // do NOT overwrite — caller must confirm via /:id/override
      const created = await prisma.phoneNumber.create({
        data: { userId: req.userId!, twilioAccountId: acc.id, phoneNumber: num, twilioSid: remote.sid, friendlyName: remote.friendlyName, status: "active", callerNameLookup: false },
      });
      results.push({ phoneNumber: num, status: "foreign_webhook", pn: remote.sid, currentVoiceUrl: remote.voiceUrl ?? undefined });
      continue;
    }

    try {
      await updateIncomingPhoneNumber(config, acc.accountSid, authToken, remote.sid, {
        voiceUrl, statusCallback: statusUrl, voiceCallerIdLookup: callerNameLookup,
      });
    } catch (e) {
      const err = e as TwilioApiError;
      results.push({ phoneNumber: num, status: "twilio_error", pn: remote.sid, error: err.message });
      continue;
    }
    const created = await prisma.phoneNumber.create({
      data: { userId: req.userId!, twilioAccountId: acc.id, phoneNumber: num, twilioSid: remote.sid, friendlyName: remote.friendlyName, status: "active", callerNameLookup },
    });
    results.push({ phoneNumber: num, status: "ok", pn: remote.sid });
  }

  const hasErrors = results.some((r) => r.status === "twilio_error" || r.status === "not_in_account");
  return reply.code(hasErrors ? 207 : 200).send({ results });
});
```

**Verify (manual, dev):** `curl -X POST .../api/phone-numbers -b session=... -H 'content-type: application/json' -d '{"phoneNumber":"+15551234567"}'`. With real Twilio creds you should see `results:[{status:"ok",pn:"PN..."}]`. With someone else's number — `status:"not_in_account"`.

### Step 5 — `POST /api/phone-numbers/:id/reconfigure` and `/:id/override`

Same file, append:

```ts
async function reconfigureOne(req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply, force: boolean) {
  const { id } = req.params as { id: string };
  const pn = await prisma.phoneNumber.findFirst({ where: { id, userId: req.userId! } });
  if (!pn) return reply.code(404).send({ error: "not found" });
  if (!pn.twilioSid) return reply.code(400).send({ error: "phone number not yet linked to Twilio PN — re-add it instead" });
  const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
  if (!acc) return reply.code(400).send({ error: "twilio not connected" });
  const authToken = decrypt(acc.authTokenEnc, config.sessionSecret);

  let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
  try { remote = await findIncomingPhoneNumber(config, acc.accountSid, authToken, pn.phoneNumber); }
  catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
  if (!remote) return reply.code(404).send({ error: "phone number not present in Twilio account" });

  if (!force && isForeignWebhook(remote.voiceUrl, config)) {
    return reply.code(409).send({ error: "foreign_webhook", currentVoiceUrl: remote.voiceUrl });
  }
  try {
    await updateIncomingPhoneNumber(config, acc.accountSid, authToken, pn.twilioSid, {
      voiceUrl: buildVoiceUrl(config), statusCallback: buildStatusUrl(config),
      voiceCallerIdLookup: pn.callerNameLookup,
    });
  } catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
  return { ok: true, twilioSid: pn.twilioSid, voiceUrl: buildVoiceUrl(config), statusCallback: buildStatusUrl(config), callerNameLookup: pn.callerNameLookup };
}

app.post("/api/phone-numbers/:id/reconfigure", { preHandler: authGuard({ secret: config.sessionSecret }) }, (req, reply) => reconfigureOne(req, reply, false));
app.post("/api/phone-numbers/:id/override",   { preHandler: authGuard({ secret: config.sessionSecret }) }, (req, reply) => reconfigureOne(req, reply, true));
```

### Step 6 — `PUT /api/phone-numbers/:id` (toggle Caller Name Lookup)

Same file, append. Re-reads Twilio, updates `VoiceCallerIdLookup` without touching voice/status URLs:

```ts
app.put("/api/phone-numbers/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
  const { id } = req.params as { id: string };
  const pn = await prisma.phoneNumber.findFirst({ where: { id, userId: req.userId! } });
  if (!pn) return reply.code(404).send({ error: "not found" });
  const body = req.body as { callerNameLookup?: boolean; friendlyName?: string };
  const updates: Record<string, unknown> = {};
  if (body.callerNameLookup !== undefined) updates.callerNameLookup = Boolean(body.callerNameLookup);
  if (body.friendlyName !== undefined) updates.friendlyName = String(body.friendlyName).trim() || null;
  if (Object.keys(updates).length === 0) return reply.code(400).send({ error: "nothing to update" });

  const updated = await prisma.phoneNumber.update({ where: { id }, data: updates });

  if (body.callerNameLookup !== undefined && pn.twilioSid) {
    const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
    if (acc) {
      const authToken = decrypt(acc.authTokenEnc, config.sessionSecret);
      try {
        await updateIncomingPhoneNumber(config, acc.accountSid, authToken, pn.twilioSid, {
          voiceUrl: buildVoiceUrl(config),
          statusCallback: buildStatusUrl(config),
          voiceCallerIdLookup: updated.callerNameLookup,
        });
      } catch (e) {
        req.log.warn({ id, err: (e as Error).message }, "CallerNameLookup sync to Twilio failed");
      }
    }
  }
  return { phoneNumber: updated };
});
```

### Step 7 — `GET /api/phone-numbers` extended response

Add a derived field per row telling the UI whether webhooks are set (computed via
`isOurWebhook`-style check, but cheaper: just inspect `twilioSid` presence and a stored
`webhookVerifiedAt` — or skip derived field, do the check client-side from `voiceUrl` we
already expose by adding it to the select). Simpler: add `voiceUrl` and `statusCallback` to
the Prisma `select` of the existing `findMany`, then let the frontend decide.

Change:
```ts
app.get("/api/phone-numbers", { ... }, async (req) => {
  const list = await prisma.phoneNumber.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: "asc" } });
  return { phoneNumbers: list };
});
```
to include `callerNameLookup` and a `webhookConfigured: Boolean(twilioSid)` (frontend logic:
if `webhookConfigured === false` → show banner).

### Step 8 — Frontend API helpers

**File:** `frontend/src/lib/api.ts` — append:

```ts
export async function reconfigurePhoneNumber(id: string): Promise<unknown> { return apiPost(`/api/phone-numbers/${id}/reconfigure`); }
export async function overridePhoneNumber(id: string): Promise<unknown>   { return apiPost(`/api/phone-numbers/${id}/override`); }
export async function updatePhoneNumber(id: string, body: { callerNameLookup?: boolean; friendlyName?: string }): Promise<unknown> {
  return apiPut(`/api/phone-numbers/${id}`, body);
}
```

(Use whichever HTTP wrapper already exists in `api.ts` — `apiPost`, `apiPut`. If only `apiGet`/`apiPost` exist, add `apiPut` analogously.)

### Step 9 — Frontend Numbers page

**File:** `frontend/src/pages/dashboard/Numbers.tsx`

- For each row: if `!phoneNumber.webhookConfigured` show inline button «Configure now»
  (calls `reconfigurePhoneNumber(id)`). On 409 toast «Controlled elsewhere, override?»
  with a confirm that calls `overridePhoneNumber(id)`.
- Add a column «Caller Name Lookup» with a checkbox bound to `phoneNumber.callerNameLookup`;
  on change, debounced 400 ms, call `updatePhoneNumber(id, { callerNameLookup })`.
- Bulk add form: add a single `Caller Name Lookup` checkbox; POST body gains
  `callerNameLookup: boolean`.
- Toast surface: any 207 result with `status === "foreign_webhook"` shows
  `Controlled by ${currentVoiceUrl} — use Override to take control`.

### Step 10 — README + env example

**File:** `backend/.env.example` — add line:
```
# Optional: override Twilio API base (defaults to https://api.twilio.com)
# TWILIO_API_BASE=https://api.twilio.com
```

**File:** `README.md` — append one paragraph under «Следующее»: «Twilio webhooks (voice +
status + Caller Name Lookup) теперь настраиваются автоматически при `POST /api/phone-numbers`.
Существующие номера без webhooks — кнопка «Configure now» в `/dashboard/Numbers` (или
`POST /api/phone-numbers/:id/override` для перехвата).»

## Risks / tradeoffs

- **Twilio rate limits** — `POST /IncomingPhoneNumbers` is per-resource, no list endpoint
  for bulk. Один номер = один GET + один POST. На 50 номеров = 100 запросов; нужно
  `await sleep(50ms)` между номерами, чтобы не упереться в 429. В плане: тонкая
  пауза в `for` цикле `POST /api/phone-numbers`. Документируем как `// ponytail: 50ms
  pacing to avoid Twilio 429 on bulk add`.
- **Public Base URL** — должен быть `https://` (Twilio отказывается слать на http).
  Уже в проде это так (Railway), но локальная разработка через ngrok.
- **Caller Name Lookup требует чтобы номер был зарегистрирован в Twilio CNAM Lookup
  product** — если у юзера этот add-on выключен, Twilio вернёт ошибку `21404` или просто
  молча проигнорирует флаг. UX: если `updateIncomingPhoneNumber` упал именно при попытке
  выставить `VoiceCallerIdLookup=true`, не откатываем всё — ставим voice/status, флаг
  сохраняем локально, в UI помечаем «Caller Name Lookup not provisioned in your Twilio
  account». (Уточнить поведение по факту одного живого теста.)
- **404 на `GET ?PhoneNumber=…`** — Twilio может вернуть 200 с пустым `incoming_phone_numbers[]`
  вместо 404. Код выше уже это учитывает (`if (!hit) return null`).

## Open questions / assumptions

- **Локальная разработка**: Twilio не достучится до `http://localhost:3000`. Сейчас
  README предлагает ngrok — оставляем как есть. В дев-режиме `twilioApiBase` и
  `publicBaseUrl` остаются продовыми, но эндпоинт `POST /api/phone-numbers` можно
  вызывать руками; выставится на ngrok-URL.
- **Поддержка `https://api.eu.twilio.com`** — отложена, не блокирует.
- **Caller Name Lookup UX при ошибке Twilio** — см. Risks. Уточнить по живому тесту.
- **Backfill «не наш»** — выбрали кнопку в UI (а не silent auto-fix). Если окажется, что
  в Numbers-странице таких 90% — добавим миграцию-скрипт, который за `O(n)` пройдёт
  существующие номера. Пока не делаем.

## Tests (deferred)

`// ponytail: tests deferred — add vitest fetch-mock suite when first caller hits a real edge case.
Spec for future suite (when added):
- backend/test/twilioPhoneNumbers.test.ts: mock fetch, verify Basic auth header, verify
  POST body encoding (form-urlencoded), verify per-number 207 behavior.
- integration: full Fastify app, mock Prisma, verify twilioSid persisted.
- one manual smoke: re-add existing number, see webhook appear in Twilio console.`

## Ready to proceed?

Жду подтверждения, чтобы выйти из плана и начать выполнение (Steps 1–10).
