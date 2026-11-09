# Multi-Subaccount Numbers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Пользователь callmax добавляет номера по одному, каждый со своим SID/token (master или любой sub), все проверки strict по кредм номера.

**Architecture:** TwilioAccount 1→N на юзера (`@@unique([userId, accountSid])`), PhoneNumber уже ссылается на свой аккаунт через `twilioAccountId`. POST /api/phone-numbers становится single-add с авто-upsert аккаунта. Все call-time пути резолвят креды через номер, а не через userId (с fallback на legacy для старых строк). Voice-конфиги `callmax-rec/trx` хранятся per-TwilioAccount (ленивый ensure), т.к. `voice.twilio.com` требует креды именно владеющего аккаунта.

**Tech Stack:** Backend Fastify + Prisma + Postgres (vitest, tsc), Frontend React 19 + Vite + Tailwind v4 (vitest), Twilio REST v2010 + voice.twilio.com v2/v3.

**Spec:** Этот план + ответы юзера 2026-10-12 (N аккаунтов на юзера / single-add форма / strict per-number). Twilio-источники: `https://www.twilio.com/docs/iam/api/subaccounts` (Authentication: master видит v2010-ресурсы сабов, sub — только свои; ресурсы на субдоменах — только кредми владеющего аккаунта; billing на master; лимит 1000 сабов), `Fetch/UpdateIncomingPhoneNumber /2010-04-01/Accounts/{AccountSid}/IncomingPhoneNumbers`.

## Global Constraints

- `npx tsc` (backend: `npx tsc -p tsconfig.json --noEmit`, frontend: `npx tsc -b --noEmit`) чистый перед сдачей каждой задачи.
- Backend тесты: `npm test` (vitest run) в `backend/`; frontend: `npm test` в `frontend/` + `npm run build` (vite) для Numbers-задачи.
- Валидаторы не дублировать: backend `backend/src/validators/twilio.ts` (validateAccountSid/validateAuthToken/validateE164/liveCheckTwilioCreds), frontend `frontend/src/lib/validators.ts` — держать в синхроне.
- Токены только AES-256-GCM через `backend/src/utils/crypto.ts` (encrypt/decrypt SESSION_SECRET), наружу только `last4`; сырой token в логах/ответах запрещён.
- Webhooks POST-only (GET не добавлять — обход подписи, Task 5 hardening); подпись HMAC-SHA1 через `backend/src/twilio/signature.ts`, fail-closed на mismatch, fail-open только на исключения БД.
- `minimal_changes`: не трогать соседний код/форматирование; каждая изменённая строка — по задаче.
- Stage только intended-файлы (`git add <path>`), никогда `git add -A`; **коммиты только по явной команде юзера** (в плане вместо commit-шагов — `git status --short` + `git diff --stat` проверка).
- После изменения кода: `graphify update .` (AST-only, бесплатно).
- Обратная совместимость при skew-деплое (Pages и Railway деплоятся независимо): новые поля в GET — аддитивные; новый фронт терпит старый бэк (optional chaining).

## Review Focus

- Токен саба с пробелами/переносом строки в форме (`" ac… "` / copy-paste из Console с `\n`) — ожидается trim до валидации, иначе ложный `wrong_length`.
- Номер уже есть у юзера, но привязан к другому SID (перенесли номер между сабами через Console Transfer) — ожидается `skipped_duplicate` без перезаписи кредов, а не молчаливый re-link на новый аккаунт.
- Звонок на номер, чей TwilioAccount удалён (SetNull, `twilioAccountId=null`) — ожидается `no-agent`/graceful TwiML, а не 500 в `/twilio/voice`.
- Два номера на один sub-SID, второй add с другим (неверным) токеном того же SID — ожидается 401 без перезаписи верного токена первым номером (upsert не должен ротировать токен на failed live-check).
- Старый фронт (textarea bulk без кредов) бьёт в новый бэк во время skew — ожидается читаемый 400 `use_single_add`, а не 500/207 с пустыми results.

---

### Task 1: DB — TwilioAccount 1→N + конфиги per-account

**Files:**
- Modify: `backend/prisma/schema.prisma:26-37` (модель TwilioAccount)
- Create: `backend/prisma/migrations/20261012_multi_subaccount/migration.sql`
- Test: `backend/test/twilio.multi-account.test.ts` (prisma-validate уровень: уникальности через mock или SQL-уровень — см. шаги)

**Interfaces:**
- Consumes: текущая схема (`TwilioAccount.userId @unique`, `PhoneNumber.twilioAccountId SetNull`).
- Produces: `TwilioAccount.{userId, accountSid, authTokenEnc, authTokenLast4, label, recordingConfigId?, transcriptionConfigId?}` с `@@unique([userId, accountSid]) + @@index([accountSid])`; миграция сохраняет все строки (pure DDL, без data-backfill).

- [ ] **Step 1: Зафиксировать новую схему (без кода)**

В `schema.prisma` заменить блок `TwilioAccount`:

```prisma
model TwilioAccount {
  id                  String        @id @default(cuid())
  userId              String
  accountSid          String
  authTokenEnc        String
  authTokenLast4      String?
  label               String?
  recordingConfigId   String?
  transcriptionConfigId String?
  createdAt           DateTime      @default(now())
  updatedAt           DateTime      @updatedAt
  user                User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  phoneNumbers        PhoneNumber[]

  @@unique([userId, accountSid])
  @@index([accountSid])
}
```

`User.twilioAccount` (1:1) удалить — остаётся только `User.phoneNumbers`. Причина: 1:1 больше не существует.

- [ ] **Step 2: Написать миграцию как чистый DDL**

`migration.sql` вручную (проверить `prisma migrate dev` локально на `callmax_dev`, НЕ на проде):

```sql
ALTER TABLE "TwilioAccount" DROP CONSTRAINT IF EXISTS "TwilioAccount_userId_key";
ALTER TABLE "TwilioAccount" ADD COLUMN IF NOT EXISTS "recordingConfigId" TEXT;
ALTER TABLE "TwilioAccount" ADD COLUMN IF NOT EXISTS "transcriptionConfigId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "TwilioAccount_userId_accountSid_key" ON "TwilioAccount"("userId", "accountSid");
CREATE INDEX IF NOT EXISTS "TwilioAccount_accountSid_idx" ON "TwilioAccount"("accountSid");
```

Файл строго UTF-8 без BOM (PowerShell пишет UTF-16 — писать через `write` tool, не через `Out-File`).

- [ ] **Step 3: Написать падающий тест на новую инвариантность**

В `backend/test/twilio.multi-account.test.ts` — тест уровня схемы через prisma mock/client: два `TwilioAccount` с одним `userId` и разными `accountSid` создаются без P2002; дубль `(userId, accountSid)` даёт P2002. Если локального Postgres нет — тест через `prisma validate` + статическая проверка схемы (regex на `@@unique([userId, accountSid])`). Минимальный вариант:

```ts
import { readFileSync } from "node:fs";
test("schema allows N accounts per user", () => {
  const s = readFileSync("prisma/schema.prisma", "utf8");
  expect(s).toMatch(/@@unique\(\[userId,\s*accountSid\]\)/);
  expect(s).not.toMatch(/userId\s+String\s+@unique/);
});
```

- [ ] **Step 4: Проверить**

Run: `npx prisma validate && npx tsc -p tsconfig.json --noEmit` в `backend/`
Expected: PASS. Затем `npm test -- twilio.multi-account` PASS.

- [ ] **Step 5: Проверить гильотину**

Run: `git status --short && git diff --stat` в корне
Expected: только `backend/prisma/schema.prisma`, `backend/prisma/migrations/...`, `backend/test/twilio.multi-account.test.ts`. Без коммита.

---

### Task 2: Backend — per-number credential resolver + подпись по нескольким SID

**Files:**
- Create: `backend/src/twilio/resolveCreds.ts`
- Modify: `backend/src/routes/twilioMedia.routes.ts:95,251,273,308,397,448,672,891,910,945` (все `findUnique({userId})` → резолвер)
- Test: `backend/test/twilio.resolveCreds.test.ts`

**Interfaces:**
- Consumes: `prisma.twilioAccount`, `prisma.phoneNumber`, `decrypt` из `utils/crypto.ts`.
- Produces:
  - `resolveCredsForNumber(phoneNumberId: string, cfg: Config) -> Promise<{ accountSid: string; authToken: string } | null>` — via `PhoneNumber.twilioAccountId → TwilioAccount`; если `twilioAccountId=null` (legacy) → fallback `findFirst({userId})` по `phoneNumber.userId`.
  - `resolveCredsForCall(callId: string, cfg) ` — via `Call.phoneNumberId → resolveCredsForNumber`, fallback `Call.userId → findFirst({userId})`.
  - `lookupAuthTokenByAccountSid(accountSid: string, cfg) -> Promise<string|null>` — `findFirst({accountSid})` глобально (без userId — вебхук не знает юзера), decrypt. Используется form-подписью как есть (уже так, добавить индекс из Task 1).

- [ ] **Step 1: Написать падающие тесты резолвера**

```ts
test("resolves sub creds via phoneNumber, not user legacy", async () => {
  // seed: user + accMaster(ACaaa) + accSub(ACbbb) + pn(+1555→accSub)
  const c = await resolveCredsForNumber(pn.id, cfg);
  expect(c?.accountSid).toBe("ACbbb...");
});
test("legacy null twilioAccountId falls back to user account", async () => {
  const c = await resolveCredsForNumber(legacyPn.id, cfg);
  expect(c?.accountSid).toBe("ACaaa...");
});
test("unknown number returns null (caller maps to no-agent, not 500)", async () => {
  await expect(resolveCredsForNumber("nope", cfg)).resolves.toBeNull();
});
```

Моки: подменить `prisma` через `vi.mock` как в `calls.bulk-delete.test.ts` (образец мока prisma в репо).

- [ ] **Step 2: Запустить, убедиться что падает**

Run: `npm test -- twilio.resolveCreds` в `backend/`
Expected: FAIL (`resolveCredsForNumber is not defined`).

- [ ] **Step 3: Реализовать `resolveCreds.ts` (минимально)**

Логика: `findUnique PhoneNumber → if twilioAccountId → findUnique TwilioAccount → decrypt → return`; иначе `findFirst TwilioAccount({userId: pn.userId})`. `resolveCredsForCall`: `findUnique Call → if phoneNumberId → делегировать`, иначе fallback по `call.userId`. Никогда не бросать на decrypt-ошибке — возвращать null (caller решает: no-agent TwiML / warn+skip).

- [ ] **Step 4: Переподключить call-time точки (без смены поведения для legacy)**

Заменить в `twilioMedia.routes.ts`: voice-recording start (~251), CNAM lookup (~273), cost backfill (~308), recording-callback transcribe submit (~397), transcript JSON lookup (~448: теперь `Call → PhoneNumber → TwilioAccount` вместо `Call.userId`), hangup в bridge (~672), recording proxy GET/DELETE (~891,910), bulk-delete token (~945: резолвить per-call внутри чанка, а не один token на всех). JSON-webhook `lookupAuthToken` — через `resolveCredsForCall` по `sourceId→Call`. Form-webhook `lookupAuthToken` — оставить `findFirst({accountSid})` (уже multi-safe).

- [ ] **Step 5: Проверить**

Run: `npm test` в `backend/` (все 173+ новых)
Expected: PASS. Run: `npx tsc -p tsconfig.json --noEmit` PASS.

- [ ] **Step 6: Проверить гильотину**

Run: `git status --short && git diff --stat`
Expected: только `backend/src/twilio/resolveCreds.ts`, `backend/src/routes/twilioMedia.routes.ts`, `backend/test/twilio.resolveCreds.test.ts`.

---

### Task 3: Backend — POST single-add с SID/token + GET с маской SID

**Files:**
- Modify: `backend/src/routes/twilio.routes.ts:64-175` (GET + POST), `backend/src/routes/twilio.routes.ts:177-257` (reconfigure/override/PUT через резолвер Task 2)
- Modify: `frontend/src/lib/api.ts:51-57` (addPhoneNumbers сигнатура) — только типы, UI в Task 5
- Test: `backend/test/twilio.phone-numbers.single.test.ts`

**Interfaces:**
- Consumes: `validateAccountSid/validateAuthToken/validateE164/liveCheckTwilioCreds`, `findIncomingPhoneNumber/updateIncomingPhoneNumber`, `resolveCredsForNumber`, prisma.
- Produces:
  - `POST /api/phone-numbers` body `{ phoneNumber: string; accountSid: string; authToken: string; label?: string; callerNameLookup?: boolean }` → `{ result: { id, phoneNumber, twilioSid, accountSidMasked, status: "ok" | "foreign_webhook" } }`. Ошибки: 400 `invalid_e164|accountSid|authToken` (с `field`), 400 `not_in_account`, 401 `invalid_credentials` (от liveCheck), 409 `duplicate` (`@@unique([userId, phoneNumber])`), 502 `twilio_error`. Старый bulk-body (`phoneNumbers` string/array без кредов) → 400 `{ code: "use_single_add", error: "Add one number with its Account SID and Auth Token" }` (Review Focus №5).
  - `GET /api/phone-numbers` → `{ phoneNumbers: [{ id, phoneNumber, friendlyName, status, twilioSid, callerNameLookup, account: { accountSidMasked, last4, label } | null }] }` (аддитивно к старому — старые клиенты игнорируют `account`).
  - `POST /api/twilio-account*` → 410 `{ code: "deprecated", error: "Credentials are now per-number" }`, GET оставить как legacy-read (возвращает `{ account: null, accounts: [...] }`) до удаления через 1 релиз — решает skew без второго эндпоинта.

- [ ] **Step 1: Написать падающие тесты single-add**

```ts
test("single add with sub creds upserts account and links number", ...); // 200 ok, prisma.create с twilioAccountId=sub.id
test("wrong sub token → 401, token of existing row NOT overwritten", ...); // liveCheck mock reject; проверить findFirst row unchanged
test("number not in this sub → 400 not_in_account", ...);
test("duplicate number for same user → 409 duplicate", ...);
test("legacy bulk body without creds → 400 use_single_add", ...);
test("GET includes accountSidMasked ACxxxx…**** + last4", ...);
```

Моки Twilio fetch как в `twilio.client.test.ts`; liveCheck мокать через `vi.mock("../../src/validators/twilio.js")` частично (сохранить настоящие validate*, мокать только сетевой liveCheck).

- [ ] **Step 2: Запустить, убедиться что падает**

Run: `npm test -- twilio.phone-numbers.single` в `backend/`
Expected: FAIL (роут ещё bulk).

- [ ] **Step 3: Реализовать (минимально, strict)**

POST: trim всех трёх полей → `validateE164(phoneNumber)` (с `normalizeE164` для скобок/дефисов) → `validateAccountSid` → `validateAuthToken` → `liveCheckTwilioCreds(apiBase, sid, token)` → `findIncomingPhoneNumber(cfg, sid, token, e164)` (именно эти креды, НЕ мастер) → null = 400 not_in_account → `upsert TwilioAccount({userId, accountSid}, {authTokenEnc: encrypt(token), last4, label})` только ПОСЛЕ успешного liveCheck+find (иначе неверный токен затёр бы верный — Review Focus №4) → `isForeignWebhook` → создать PhoneNumber без перенастройки VoiceUrl (status foreign_webhook) либо `updateIncomingPhoneNumber` + create (status ok) → P2002 = 409. Pacing/sleep удалить (1 номер — 429 невозможен). reconfigure/override/PUT: заменить `findUnique({userId})` на `resolveCredsForNumber(pn.id)`.

- [ ] **Step 4: Проверить**

Run: `npm test` в `backend/` Expected: PASS. `npx tsc -p tsconfig.json --noEmit` PASS.

- [ ] **Step 5: Проверить гильотину**

`git status --short && git diff --stat` — только `twilio.routes.ts`, `lib/api.ts` (типы), тест.

---

### Task 4: Backend — voice-конфиги per-account + агенты без userId-аккаунта

**Files:**
- Modify: `backend/src/routes/agents.routes.ts:130,277` (provisioning), `backend/src/routes/twilioMedia.routes.ts` (startCallRecording/submitTranscription — уже на резолвере, здесь только выбор configId с аккаунта)
- Test: `backend/test/agents.per-account-config.test.ts`

**Interfaces:**
- Consumes: `ensureRecordingConfig/ensureTranscriptionConfig` из `twilio/voiceConfigs.ts`, `resolveCredsForNumber`, `TwilioAccount.recordingConfigId/transcriptionConfigId` (Task 1).
- Produces: правило — `recordingConfigId/transcriptionConfigId` читаются/пишутся на `TwilioAccount` номера (`defaultNumber → twilioAccount`), `Agent.recordingConfigId/transcriptionConfigId` — legacy-read-only fallback когда у номера нет аккаунта. Создание агента с `callRecord/callTranscript` без `defaultNumberId` → 409 `default_number_required` (неоткуда взять sub-креды для `voice.twilio.com`).

- [ ] **Step 1: Написать падающие тесты**

```ts
test("agent create with record provisions config on number's sub account, not master's", ...);
test("agent create record without defaultNumber → 409 default_number_required", ...);
test("call recording uses pn account configId (legacy agent field ignored when account has one)", ...);
```

- [ ] **Step 2: Запустить**

Run: `npm test -- agents.per-account-config` Expected: FAIL.

- [ ] **Step 3: Реализовать**

`agents.routes.ts` POST/PUT: при `resolved.callRecord/callTranscript` → требовать `defaultNumberId` (или существующий `defaultNumberId` на PUT) → `resolveCredsForNumber` → `ensureRecording/TranscriptionConfig(subSid, subToken, cbUrl)` → сохранить id на `TwilioAccount` (update) + дублировать на Agent для чтения старым кодом. Call-time: `recordingConfigId = twilioAccount.recordingConfigId ?? agent.recordingConfigId`, аналогично transcription; если null и флаг on — warn+skip без 500.

- [ ] **Step 4: Проверить**

Run: `npm test` + `npx tsc -p tsconfig.json --noEmit` в `backend/` Expected: PASS.

- [ ] **Step 5: Проверить гильотину**

Только `agents.routes.ts`, затронутые строки `twilioMedia.routes.ts`, тест.

---

### Task 5: Frontend — форма 1 номер + SID/token, компактный список

**Files:**
- Modify: `frontend/src/pages/dashboard/Numbers.tsx` (вся страница), `frontend/src/lib/validators.ts` (проверить isAccountSid/isAuthToken уже есть — переиспользовать), `frontend/src/lib/api.ts` (типы add/get)
- Test: `frontend/src/pages/dashboard/Numbers.test.tsx` (или рядом `__tests__`), расширить `frontend/src/lib/validators.test.ts` если нет кейса trim

**Interfaces:**
- Consumes: `GET/POST /api/phone-numbers` из Task 3 (с толерантностью: `account` может отсутствовать на старом бэке → показать `—`).
- Produces: UI — блок Twilio Account (SID/token + Save) УДАЛЁН; новая форма `Phone (E.164) | Account SID | Auth Token | [CNAM checkbox] [Add number]`; валидация inline (sidError/tokenError как сейчас + e164); список: колонки `Number | Name | Account (AC12…**** ····last4) | CNAM | Webhook | actions`. Ошибка bulk→single с бэка (`use_single_add`) маппится в `messageForBackendError`.

- [ ] **Step 1: Написать падающие тесты**

```tsx
test("single form validates SID/token/e164 inline and disables Add", ...);
test("renders account mask per row from GET", ...); // accountSidMasked
test("tolerates legacy GET without account (shows —)", ...);
test("maps use_single_add backend error to human text", ...);
```

vitest + testing-library как в существующих `twilio.test.ts`/`api.test.ts` (проверить импорты там перед копипастой).

- [ ] **Step 2: Запустить**

Run: `npm test -- Numbers` в `frontend/` Expected: FAIL.

- [ ] **Step 3: Реализовать (минимально)**

Удалить `sid/token/saveAccount` блок и `bulk` textarea-логику; один `phone/sid/token` state + существующие `validateAccountSid/validateAuthToken/validateE164`; `addNumbers` → `api.addPhoneNumbers({phoneNumber, accountSid, authToken, callerNameLookup})`; после успеха очистить только phone (SID/token оставить для следующего номера того же саба — ускоряет ввод нескольких номеров саба); таблица + колонка Account. `api.ts`: `addPhoneNumbers(data: {phoneNumber, accountSid, authToken, ...})`, `getPhoneNumbers` тип с `account?: {...} | null`.

- [ ] **Step 4: Проверить**

Run: `npm test` в `frontend/` PASS; `npm run build` PASS (vite, без ошибок типов).

- [ ] **Step 5: Проверить гильотину**

`git status --short && git diff --stat` — только Numbers.tsx, api.ts, validators (если менялся), тесты.

---

### Task 6: Сквозная проверка + зачистка legacy

**Files:**
- Modify: удалить `sleep()` pacing + bulk-ветки в `twilio.routes.ts` если остались; удалить неиспользуемые импорты; `TWILIO_MEDIA_STREAMS.md` + `README.md` (секция Numbers) обновить
- Test: полные прогоны, без новых файлов

**Interfaces:**
- Consumes: результаты Tasks 1–5.
- Produces: `npm test` backend+frontend зелёные, `tsc` чистые, `vite build` ок, `graphify update .` выполнен, доки отражают single-add.

- [ ] **Step 1: Прогнать всё**

Run в `backend/`: `npm test` Expected: 173+ PASS (число растёт с новыми тестами Tasks 1–4).
Run в `frontend/`: `npm test` Expected: PASS; `npm run build` Expected: exit 0.

- [ ] **Step 2: Проверить типы**

Run: backend `npx tsc -p tsconfig.json --noEmit`, frontend `npx tsc -b --noEmit` Expected: оба чистые.

- [ ] **Step 3: Обновить граф и доки**

Run: `graphify update .` в корне. Обновить `TWILIO_MEDIA_STREAMS.md` (убрать bulk, описать per-number creds + per-account configs) и `README.md` секцию Numbers (1 номер + SID/token).

- [ ] **Step 4: Финальная гильотина**

Run: `git status --short && git diff --stat` Expected: только intended-файлы; `session-memory.md`, `.agents/skills/*`, кэши — не в stage. Коммит НЕ делать (ждём явной команды).

---

## Self-Review (проведён при написании)

1. Spec coverage: single-add форма (T3+T5) ✅; SID/token per-number + strict проверки (T3) ✅; хранение и привязка к юзеру (T1+T3) ✅; компактный фронт (T5) ✅; фронт+бэк+БД затронуты ✅; права сабов из доков учтены (v2010 через свои креды, voice.* только свои — T2+T4) ✅.
2. Step scan: каждый шаг — одно действие с проверяемым результатом; тел функций нет, только сигнатуры и инварианты; `TBD` нет.
3. Type consistency: `resolveCredsForNumber/resolveCredsForCall/lookupAuthTokenByAccountSid`, `accountSidMasked/last4`, `recordingConfigId/transcriptionConfigId` на TwilioAccount — имена едины во всех задачах; `use_single_add/deprecated/duplicate/not_in_account` коды едины.
4. Review Focus: 5 строк выше, каждая привязана к тесту (trim→T5, transfer→T3 duplicate-тест, null-account→T2 null-тест, token-overwrite→T3 401-тест, skew→T3 use_single_add + T5 tolerant-GET).
5. Proportion: план ~длины изменённого кода (6 задач на ~8 файлов), тел алгоритмов нет — только решения, которые исполнитель не выведет сам (где хранить конфиги, порядок liveCheck→find→upsert, fallback-цепочки).
