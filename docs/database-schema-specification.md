# Database Schema Specification

| Метаданные | Значение |
|---|---|
| **Дата** | 2026-12-09 |
| **Объём (scope)** | Вся база данных приложения CallMax: все 17 Prisma-моделей (identity, telephony, LLM/TTS, agents/calls, CRM), Prisma-конфигурация, миграции, окружения, multi-tenancy. Не ограничивается CRM. |
| **Источники** | `backend/prisma/schema.prisma` (полностью, 336 строк); `backend/prisma/migrations/**` (18 миграций + `migration_lock.toml`); `backend/package.json`; `backend/src/db/client.ts` и код роутов/сервисов; `backend/.env.example`; `README.md`; `AGENTS.md`; read-only live-проверки (см. раздел Verification) |
| **Статус верификации** | **Частично live-проверено:** `npx prisma migrate status` и `npx prisma db pull --print` выполнены 2026-12-09 против БД `callmax_dev` (см. Verification). Остальное — вывод из кода (schema/миграции/использующий код), помечено явно. **Состояние production-БД не проверялось и не утверждается.** |
| **Версия Prisma** | `prisma` и `@prisma/client` установлены в **6.19.3** (проверено по `node_modules`); в `package.json` объявлено `^6.8.2`. Синтаксис — Prisma 6, не Prisma 7. |

---

## 1. Executive summary

- База — **PostgreSQL** (провайдер `postgresql`), управляется через **Prisma ORM 6.19.3**: один схемный файл `backend/prisma/schema.prisma` (17 моделей) и 18 миграций в `backend/prisma/migrations/`.
- **Таблиц ровно 17**, все создаются Prisma-миграциями как таблицы в схеме `public` с именами моделей **без переименований** (нет `@@map`/`@map`): `"User"`, `"Agent"`, `"Call"` и т.д. Live-проверка `db pull --print` показала те же 17 моделей, что и схема — расхождений с БД нет.
- **Типовые конвенции:** PK — `TEXT` (cuid) на колонке `id`; временные метки — `TIMESTAMP(3)` с `createdAt DEFAULT CURRENT_TIMESTAMP` и `updatedAt`, который заполняет Prisma-клиент (`@updatedAt`, в SQL — `NOT NULL` без default); JSON — `JSONB`; статусы/типы — **колонки `TEXT` со значениями, описанными только в комментариях схемы** (enum-типов в проекте нет вообще); массивы — `TEXT[]`.
- **Домены:** identity (`User`), telephony (`TwilioAccount`, `PhoneNumber`, `SaasNumber`, `CarrierForwardCode`), LLM/TTS (`ExternalLlmModel`, `GatewayLlmModel`, `TtsConfig`), agents/calls (`Agent`, `Call`), CRM (`Business`, `BusinessMember`, `Contact`, `Employee`, `Service`, `Vehicle`, `Appointment`).
- **Multi-tenancy двухуровневый и только на уровне приложения:** часть данных принадлежит пользователю (`userId`), часть — бизнесу (`businessId` + членство в `BusinessMember`). Ни Row-Level Security, ни триггеров/проверок на уровне БД **нет** — тенант-изоляция обеспечивается только тем, что запросы в коде фильтруют по `userId`/`businessId` (см. раздел 7).
- **Связи в основном «мягкие»:** много где FK — `ON DELETE SET NULL`, а там, где данных жалко, `RESTRICT`. Каскадное удаление — только от владельца (`User`, `Business`) к его прямым объектам. Есть и «висячие» колонки-ссылки **без FK** (`Call.phoneNumberId`, `Agent.llmGatewayModelId`, `Agent.ttsVoices`-ключи, `TtsConfig.fallbackPipelineId`, `SaasNumber.assignedUserId`) — перечислены в разделах по моделям и в Tech debt.
- **Данные с ограниченным жизненным циклом:** стенограммы (`Call.transcriptText`) и ссылки на запись хранятся в самой `Call`; временная ссылка (`audioUrlTransient`) против постоянного ключа в R2 (`recordingR2Key`) разделены намеренно.

---

## 2. Architecture overview

```
backend/.env (DATABASE_URL) ──► PrismaClient (singleton, src/db/client.ts)
                                      │
                                      ▼
                        PostgreSQL, schema "public"
        ┌──────────────┬──────────────┬──────────────┬──────────────┐
   identity        telephony        LLM / TTS      agents/calls       CRM
    User          TwilioAccount   ExternalLlmModel     Agent          Business
     │            PhoneNumber     GatewayLlmModel       │  │        ┌───┼───────┐
     ├─(1:N)──►   SaasNumber      TtsConfig             │  │   BusinessMember Contact
     │            CarrierForwardCode                    │  │        │  Employee Service
     │                                                  ▼  ▼     Vehicle  Appointment
     └──────────────────────────────────────────────── Call
```

- Приложение — Fastify-бэкенд (`backend/src`), Prisma импортируется из единой точки `src/db/client.ts`.
- Миграции применяются: локально/dev — `npx prisma migrate dev` (см. README), на деплое — `npx prisma migrate deploy` как pre-deploy шаг (`backend/package.json` → `start`, README L68/L77).
- Сиды данных (справочники) встроены в миграции: `CarrierForwardCode`, `GatewayLlmModel`, `TtsConfig` (см. §6.2).

---

## 3. Prisma configuration

### 3.1 Блоки схемы (`backend/prisma/schema.prisma`, L1–L8)

```prisma
generator client {
  provider = "prisma-client-js"     // L1–L3: генерация типизированного клиента
}

datasource db {
  provider = "postgresql"           // L5–L8
  url      = env("DATABASE_URL")    // берётся из backend/.env (см. раздел 10)
}
```

- Других `datasource`/`generator` блоков нет. `migration_lock.toml` подтверждает `provider = "postgresql"` (`backend/prisma/migrations/migration_lock.toml`, L3).
- Схема **не использует** `@map`/`@@map` — физические имена таблиц/колонок совпадают с именами в схеме Prisma (проверено по SQL миграций: `CREATE TABLE "User"` и т.д.).

### 3.2 Клиент и транзакции

- Синглтон: `backend/src/db/client.ts` (L1–L8) — `export const prisma = new PrismaClient()` (один инстанс на процесс) + `disconnectDb()` для `prisma.$disconnect()`.
- **`prisma.$transaction` в проекте не используется** (grep по всему репозиторию — 0 совпадений). Вместо транзакций — идемпотентные паттерны: `upsert` (`twilio.routes.ts` L111), повторная проверка после гонки (`twilio.routes.ts` L142–L144), `updateMany` с условием-фронтирой (`twilioMedia.routes.ts` L634, L775), ручная последовательность «сначала снять агента с публикации, потом удалить модель» (`llmModels.routes.ts` L106–L110; аналогичная логика в SQL-миграции `20261110120000_remove_agentrouter_llm_models`).
- Prisma-клиент используется во всех слоях: `src/routes/*`, `src/crm/**`, `src/appointments/*`, `src/twilio/*`, `src/agents/*`, `src/auth/routes.ts`.

### 3.3 Пакеты и скрипты (`backend/package.json`)

| Что | Значение |
|---|---|
| `prisma` (declared) | `^6.8.2` (L25) |
| `@prisma/client` (declared) | `^6.8.2` (L22) |
| **Фактически установлено** | **6.19.3** и **6.19.3** (прочитано из `node_modules/prisma/package.json` и `node_modules/@prisma/client/package.json`, 2026-12-09) |
| `npm run db:generate` | `prisma generate` (L11) |
| `npm run db:migrate` | `prisma migrate dev` (L12) — создание/применение миграций |
| `npm run db:deploy` | `prisma migrate deploy` (L13) — применение без генерации новых |
| `npm run build` | `prisma generate && tsc` (L9) |
| `npm run start` | `npx prisma migrate deploy && node dist/server.js` (L8) — **миграции на каждом старте/деплое** |
| `npm run dev` | tsx-watch без автоприменения миграций (L7) |
| `npm run test` | `vitest run` (L10) — тесты в `backend/test/*.test.ts` (мокают Prisma, живую БД не трогают) |

### 3.4 Соглашения обозначений (конвенции схемы)

| Конвенция | Как реализовано | Где |
|---|---|---|
| Имена таблиц | Prisma-модель = имя таблицы как есть (PascalCase), без `@@map` | вся схема |
| PK | `id String @id @default(cuid())` → `TEXT PRIMARY KEY` | все 17 моделей |
| `createdAt` | `DateTime @default(now())` → `TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP` | все 17 моделей (включая `BusinessMember`) |
| `updatedAt` | `DateTime @updatedAt` → `TIMESTAMP(3) NOT NULL` **без** SQL-default: значение пишет Prisma-клиент при каждом `update` | все модели, кроме `BusinessMember` |
| JSON | `Json` / `Json?` → `JSONB` | `CarrierForwardCode.codes`, `Agent.ttsVoices`, `Agent.publishedConfig`, `Call.timelineJson`, `Business.config`, `TtsConfig.params` |
| Массивы | `String[] @default([])` → `TEXT[] DEFAULT ARRAY[]::TEXT[]` | `Agent.fallbackModelIds`, `Agent.languageCodes`, `Agent.keyterms` |
| Enum | **Отсутствуют.** Всё, что в других проектах было бы enum (`status`, `direction`, `llmMode`, `source`, `role`, `provider`…), — `String` со списком значений в комментарии схемы | например `Agent.status` L168, `Call.status` L195 |
| Длинный текст | `@db.Text` на `systemPrompt`, `greeting`, `transcriptText`, `audioUrlTransient`, `note` (Contact/Appointment) — на PostgreSQL это эквивалентно обычному `text` (явная аннотация, документационная) | L149–150, L203, L205, L259, L324 |
| Секреты | шифруются приложением (AES-256-GCM через `utils/crypto.ts` + `SESSION_SECRET`) и хранятся как `*Enc` + `*Last4` | `TwilioAccount.authTokenEnc` (L32), `ExternalLlmModel.apiKeyEnc` (L99) |
| Связи без FK | ссылки-строки, на которые ORM-связь не объявлена | перечислены по моделям ниже и в разделе 9 |

---

## 4. Inventory: все 17 моделей

Ниже — каждая ровно один раз, в порядке следования в `backend/prisma/schema.prisma`.

### 4.1 Identity

#### `User` — `schema.prisma` L11–L26

**Назначение:** аккаунт пользователя, чистый Google OAuth (пароля нет, см. комментарий L10). Корень владельца для всей персональной части данных.

| Поле | Тип | Ограничения / default |
|---|---|---|
| `id` | String | PK, `cuid()` |
| `email` | String | `@unique` |
| `googleId` | String | `@unique` (sub из Google OAuth) |
| `name`, `avatarUrl` | String? | nullable |
| `createdAt` | DateTime | `now()` |
| `updatedAt` | DateTime | `@updatedAt` |

- **Связи (1:N, обратные):** `twilioAccounts`, `phoneNumbers`, `externalLlmModels`, `agents`, `calls`, `businesses`, `businessMembers` — все FK `onDelete: Cascade` со стороны «много».
- **Уникальности/индексы:** только два `@unique` (email, googleId); отдельных `@@index` нет.
- **Используется:** `src/routes/auth.routes.ts` (upsert при OAuth L68, чтение сессии L93, L112); косвенно — все роуты через `req.userId`.
- **Примечание:** `updatedAt` у `BusinessMember` отсутствует, но у `User` есть; `User` не имеет ни одного `@@index` кроме уникальных — ожидаемо для таблицы по email/Google-id.
- **FK от `User` также ведёт в `BusinessMember`** (Cascade, L248; уникальность/индексы и полное описание — в §4.5).

*(Остальные модели с FK на `User`: `TwilioAccount`, `PhoneNumber`, `ExternalLlmModel`, `Agent`, `Call`, `Business` — описаны в своих subsections.)*

### 4.2 Telephony

#### `TwilioAccount` — L28–L44

**Назначение:** подключённый Twilio-субаккаунт пользователя (учётка Twilio с API-кредами). Модель «мульти-субаккаунт»: у пользователя может быть несколько аккаунтов (уникальность — пара `userId+accountSid`, а не один `userId`; так и стало после миграции `20261012_multi_subaccount`).

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `userId` | String | FK → `User`, **Cascade** (L39) |
| `accountSid` | String | часть unique `@@unique([userId, accountSid])` (L42) |
| `authTokenEnc` | String | токен Twilio, AES-256-GCM (комментарий L32) |
| `authTokenLast4` | String? | для отображения |
| `label`, `recordingConfigId`, `transcriptionConfigId` | String? | nullable |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Индексы:** `@@unique([userId, accountSid])` (L42), `@@index([accountSid])` (L43).
- **Связи:** `user` (Cascade); обратно `phoneNumbers` (1:N).
- **Используется:** `src/twilio/resolveCreds.ts` (L37, L43, L72 — резолв кредов для звонка), `src/routes/twilio.routes.ts` (список/`upsert` L25, L111), `twilioMedia.routes.ts` L280.
- **Удаление:** каскад от `User`; `PhoneNumber.twilioAccountId` при этом — `SetNull` (номера переживают удаление аккаунта).

#### `PhoneNumber` — L46–L67

**Назначение:** телефонный номер, привязанный к пользователю, из одного из источников (`source`: `own_twilio | callmax | ClientTwilioNumber | ClientRealNumber`, default `own_twilio`, L50). Служит точкой маршрутизации входящих и «дефолтным/резервным» номером агента.

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `userId` | String | FK → `User`, **Cascade** (L59) |
| `twilioAccountId` | String? | FK → `TwilioAccount`, **SetNull** (L60) |
| `saasNumberId` | String? | FK → `SaasNumber`, **SetNull** (L61) |
| `source` | String | default `own_twilio` |
| `phoneNumber` | String | E.164 |
| `twilioSid` | String? | `@unique` (PNxxx) |
| `friendlyName` | String? | |
| `status` | String | default `active` (`active \| pending \| released`) |
| `callerNameLookup` | Boolean | default `false` |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Уникальности/индексы:** `@unique(twilioSid)` (L53), `@@unique([userId, phoneNumber])` (L65), `@@index([userId])` (L66).
- **Связи:** `user` Cascade; `twilioAccount` SetNull; `saasNumber` SetNull; **две самосвязи с `Agent`** через именованные роли: `defaultForAgents`/`reserveForAgents` (L62–L63) ↔ `Agent.defaultNumber`/`Agent.reserveNumber` (обе SetNull, L177–L178).
- **Используется:** `src/routes/twilio.routes.ts` (CRUD, L42–L266), `src/routes/twilioMedia.routes.ts` (маршрутизация входящего по номеру L170–L186), `src/agents/numberSources.ts`, `src/twilio/resolveCreds.ts`, `src/routes/saasNumbers.routes.ts`.
- **Удаление:** из кода — номер сначала «отвязывается» от агентов (`agent.updateMany ... defaultNumberId: null`, `twilio.routes.ts` L257–L260) и пула (L264), потом `delete` (L266); в FK — SetNull со всех сторон.

#### `SaasNumber` — L69–L81

**Назначение:** пул номеров, принадлежащий самому CallMax («Main» forward-номера). Пул пополняется владелец приложения вручную SQL (комментарий L69–L70); 1 номер = 1 тенант через статус `assigned`.

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `phoneNumber` | String | `@unique` (E.164) |
| `label`, `note` | String? | |
| `status` | String | default `free` (`free \| assigned`) |
| `assignedUserId` | String? | **строка без FK** (не связана с `User`) |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Связи:** только обратная `phoneNumbers` (1:N через `PhoneNumber.saasNumberId`, SetNull). `assignedUserId` FK не имеет.
- **Индексы:** только `@unique(phoneNumber)` (L73).
- **Используется:** `src/routes/saasNumbers.routes.ts` (список L12, атомарная выдача через `updateMany` L31, освобождение L36, выдача в `PhoneNumber` L63).

#### `CarrierForwardCode` — L83–L91

**Назначение:** справочник кодов переадресации операторов связи «данными, а не кодом» — редактируется в БД без деплоя (комментарий L83).

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `carrier` | String | `@unique` |
| `codes` | Json (JSONB, NOT NULL) | массив `[{code, kind}]` |
| `instructions` | String? | текст для UI |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Связи:** нет (справочник-изолят). FK никуда не ведёт и ниоткуда не приходит.
- **Сид:** заполняется миграцией `20261108133957_saas_pool_and_carrier_codes` (8 операторов: Universal PSTN, AT&T, Verizon, T-Mobile, Google Voice, Dialpad, Ooma, Nextiva).
- **Используется:** `src/routes/saasNumbers.routes.ts` L80 (GET списка для UI).

### 4.3 LLM / TTS

#### `ExternalLlmModel` — L93–L108

**Назначение:** пользовательский (BYO) LLM-провайдер: имя, modelId, baseUrl и API-ключ, зашифрованный на уровне приложения (`apiKeyEnc`, AES-256-GCM; L99). Используется в режиме `llmMode: custom`.

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `userId` | String | FK → `User`, **Cascade** (L103) |
| `name` | String | часть `@@unique([userId, name])` (L106) |
| `modelId`, `baseUrl` | String | |
| `apiKeyEnc` | String | шифрован, L99 |
| `apiKeyLast4` | String? | |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Индексы:** `@@unique([userId, name])` (L106), `@@index([userId])` (L107).
- **Связи:** `user` Cascade; обратно `agents` (1:N, `Agent.externalLlmModelId` → **SetNull**, L175).
- **Используется:** `src/routes/llmModels.routes.ts` (CRUD; удаление блокируется, если модель привязана к агенту, L106–L110).
- **История:** миграция `20261110120000_remove_agentrouter_llm_models` удаляла из этой таблицы записи AgentRouter (с предварительным переводом затронутых агентов в `draft` + `llmMode='managed'` — пример данных-миграции с защитой «тихого» сломанного агента).

#### `GatewayLlmModel` — L110–L121

**Назначение:** белый список моделей AssemblyAI LLM Gateway (curated: stream + tools + tool_choice). Выпадашка Inbound читает **только** эту таблицу, без захардкоженных списков (комментарий L111); `modelId` — официальный ID Gateway с учётом регистра (L112).

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `modelId` | String | `@unique` |
| `name`, `creator` | String | |
| `toolUse` | Boolean | default `true` |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Связи:** **нет FK** ни в одну, ни в другую сторону. Ссылка на неё со стороны `Agent` — свободная строка `Agent.llmGatewayModelId` (L152) **без FK** (значение проверяется в коде: `agents.routes.ts` L101 `findUnique({ where: { modelId } })`).
- **Сид:** 10 моделей в миграции `20260929120000_add_gateway_llm_models`.
- **Используется:** `src/routes/llmGateway.routes.ts` L11 (список), `src/routes/agents.routes.ts` L101 (валидация при сохранении агента).

#### `TtsConfig` — L123–L139

**Назначение:** платформенный реестр TTS-конфигураций (платит CallMax; арендаторы только выбирают строку). Ключей в таблице нет — credentials живут на сервере (`GEMINI_PLATFORM_API`, комментарий L124). Провайдер расширяем: `assemblyai | gemini | grok | cartesia (заглушки) | будущие` (L131).

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `type` | String | default `custom` (`default \| custom`) |
| `name` | String | `@unique` |
| `provider` | String | `assemblyai \| gemini \| grok \| cartesia \| …` |
| `modelId` | String | `assemblyai-tts-1 \| gemini-3.8-flash-tts \| gemini-3.8-flash-lite-tts` |
| `params` | Json? | параметры конвейера per-provider |
| `allowCrossProviderFallback` | Boolean | default `false` |
| `fallbackPipelineId` | String? | **ссылка на другую строку `TtsConfig` без FK** |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Связи:** только обратная `agents` (1:N через `Agent.ttsConfigId` → **SetNull**, L176).
- **Индексы:** `@unique(name)` (L130). Индекса на самой таблице для FK нет; индекс `Agent_ttsConfigId_idx` (по внешнему ключу со стороны `Agent`) создан миграцией `20261120060925` по `@@index([ttsConfigId])` (L183).
- **Сид:** `tts_default_aai` и `tts_platform_gemini` (миграция `20261120060925_voice_cascade_tts`).
- **Используется:** `src/routes/ttsConfigs.routes.ts` L13 (список), `agents.routes.ts` (L51, L175, L313, L604 — валидация/публикация), `twilioMedia.routes.ts` L699 (фолбэк-пайплайн).

---

### 4.4 Agents / Calls

#### `Agent` — L141–L185

**Назначение:** голосовой агент (входящий/исходящий) — центральная конфигурация голосового каскада: промпт, LLM-режим, TTS-пайплайн, номера, лимиты и флаги записи/стенограммы. Статусная модель `draft → active → archived` (L168).

| Поле | Тип | Default / ограничения | FK (onDelete) |
|---|---|---|---|
| `id` | String | PK, cuid | — |
| `userId` | String | обяз. | → `User` **Cascade** (L173) |
| `businessId` | String? | nullable | → `Business` **Restrict** (L174) |
| `name` | String | | — |
| `direction` | String | `inbound` | — |
| `clientNumber` | String? | info-only, «Main»-сценарий (L147) | — |
| `ttsVoices` | Json | `{}` — карта `TtsConfig.id \| "default" → voice` (L148) | — |
| `systemPrompt`, `greeting` | String `@db.Text` | NOT NULL | — |
| `llmMode` | String | `gateway` (`gateway \| custom`) | — |
| `llmGatewayModelId` | String? | **ссылка на `GatewayLlmModel.modelId` без FK** | — |
| `fallbackModelIds` | String[] | `[]`, ≤2 fallback-модели Gateway (L153) | — |
| `circuitBreaker` | Boolean | `false` | — |
| `externalLlmModelId` | String? | | → `ExternalLlmModel` **SetNull** (L175) |
| `ttsConfigId` | String? | `null` = дефолтный AssemblyAI TTS-1 (L156) | → `TtsConfig` **SetNull** (L176) |
| `languageCodes` | String[] | `[]`, ISO 639-1 | — |
| `keyterms` | String[] | `[]`, ≤100 × ≤50 симв. | — |
| `defaultNumberId` | String? | роль `AgentDefaultNumber` | → `PhoneNumber` **SetNull** (L177) |
| `reserveNumberId` | String? | роль `AgentReserveNumber` | → `PhoneNumber` **SetNull** (L178) |
| `maxConcurrentCalls` | Int | `1` | — |
| `fallbackStrategy` | String | `forward` (`forward \| agent_pool \| queue \| voicemail`) | — |
| `callRecord` / `callTranscript` | Boolean | `false` / `false` | — |
| `recordingConfigId`, `transcriptionConfigId` | String? | строки-конфиги, FK нет | — |
| `maxDurationSeconds` | Int | `180` (60–10800; авто-`session.end` по bridge-таймеру, L167) | — |
| `status` | String | `draft` (`draft \| active \| archived`) | — |
| `publishedConfig` | Json? | key-free снапшот последней публикации (L169) | — |
| `publishedAt` | DateTime? | | — |
| `createdAt`/`updatedAt` | DateTime | стандарт | — |

- **Индексы:** `@@index([userId])` L181, `@@index([status])` L182, `@@index([ttsConfigId])` L183, `@@index([businessId])` L184.
- **Связи:** 6 FK наружу (см. таблицу), обратно: `calls` (1:N, `Call.agentId` → SetNull).
- **Используется:** `src/routes/agents.routes.ts` (CRUD/публикация, весь файл), `src/routes/twilioMedia.routes.ts` (роутинг звонков L171–L230, лимиты L221, TTS L655+), `src/crm/routes/businesses.routes.ts` (L183–L203 — привязка агента к бизнесу), `src/agents/numberSources.ts`.
- **Удаление:** `userId` Cascade; `businessId` **Restrict** — нельзя удалить бизнес, к которому привязаны агенты (см. §8.1); остальные FK — SetNull.

#### `Call` — L187–L219

**Назначение:** одна телефонная сессия: метаданные Twilio, стоимость, стенограмма, таймлайн и ссылки на аудио. Основной носитель PII/контента звонка.

| Поле | Тип | Ограничения | FK (onDelete) |
|---|---|---|---|
| `id` | String | PK, cuid | — |
| `userId` | String | | → `User` **Cascade** (L210) |
| `agentId` | String? | | → `Agent` **SetNull** (L211) |
| `phoneNumberId` | String? | **без FK** (только `@@index`, L215) | — |
| `twilioCallSid` | String? | `@unique` (CAxxx, L192) | — |
| `assemblySessionId` | String? | id STT-сессии | — |
| `direction` | String | `inbound \| outbound` | — |
| `status` | String | `queued \| ringing \| in-progress \| completed \| failed \| no-answer \| busy-forwarded` (L195) | — |
| `from`, `to` | String | E.164 | — |
| `fromCountry`, `callerName`, `cost`, `costUnit` | String? | | — |
| `durationSeconds` | Int? | | — |
| `transcriptText` | String? `@db.Text` | стенограмма (PII) | — |
| `timelineJson` | Json? | сегменты таймлайна | — |
| `audioUrlTransient` | String? `@db.Text` | **временная** ссылка на запись (истекает) | — |
| `recordingR2Key` | String? | **постоянный** ключ объекта в R2 | — |
| `twilioRecordingSid` | String? | RIDxxx | — |
| `createdAt`/`updatedAt` | DateTime | стандарт | — |

- **Индексы (L213–L218):** `userId`, `agentId`, `phoneNumberId`, `status`, `createdAt`, `twilioRecordingSid`.
- **Связи:** 2 FK (`user` Cascade, `agent` SetNull); `phoneNumberId` — колонка-ссылка **без** FK-ограничения (в миграции `20260827053655` создаётся только индекс `Call_phoneNumberId_idx`, L130).
- **Используется:** `src/routes/twilioMedia.routes.ts` (создание/обновление/закрытие звонка, запись стенограммы L524, bulk-операции L858–L948), `src/crm/routes/journal.routes.ts` L45–L56 (журнал), `costBackfill`/детали в тестах.
- **Удаление:** из API — массовое удаление по `userId` (`deleteMany` L948); «мягкие» обнуления — `updateMany` с фронтирой `status: "in-progress"` (L634, L775) и обнуление аудио/стенограммы (L902, L912).

### 4.5 CRM

#### `Business` — L221–L239

**Назначение:** бизнес-профиль арендатора CRM (салон/автосервис). `userId` — создатель, но «источник истины — membership» (комментарий L223): доступ определяется через `BusinessMember`.

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `userId` | String | FK → `User`, **Cascade** (L229) |
| `name` | String | |
| `industry` | String | `beauty_salon \| auto_service` (L225) |
| `config` | Json (JSONB NOT NULL) | `BusinessConfig` из `src/crm/templates` (L226) |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Индексы:** `@@index([userId])` (L238).
- **Связи (1:N, обратные):** `members`, `contacts`, `employees`, `services`, `vehicles`, `appointments` — **Cascade**; `agents` — FK `Agent.businessId` **Restrict**.
- **Используется:** `src/crm/routes/businesses.routes.ts` (список/создание/обновление/настройки/привязка агентов), `src/crm/routes/journal.routes.ts` L29, `src/crm/services/membership.ts`.

#### `BusinessMember` — L241–L252

**Назначение:** членство пользователя в бизнесе — реальный механизм доступа (multi-tenancy CRM).

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `businessId` | String | FK → `Business`, **Cascade** (L247) |
| `userId` | String | FK → `User`, **Cascade** (L248) |
| `role` | String | default `owner`; «v1: только owner» (L245) |
| `createdAt` | DateTime | `now()` — **`updatedAt` у модели нет** |

- **Уникальности/индексы:** `@@unique([businessId, userId])` (L250), `@@index([userId])` (L251).
- **Связи:** 2 FK, оба Cascade; обратно — `business`, `user`.
- **Используется:** `src/crm/services/membership.ts` L11 (`requireMembership` — гейт всех CRM-роутов), `businesses.routes.ts` L109 (создание членства сразу при создании бизнеса), `appointments/service.ts` L16.

#### `Contact` — L254–L268

**Назначение:** контакт (клиент) бизнеса; владелец автомобиля в связке с `Vehicle`.

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `businessId` | String | FK → `Business`, **Cascade** (L262) |
| `name` | String | |
| `phone` | String | E.164 |
| `note` | String? `@db.Text` | |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Уникальности/индексы:** `@@unique([businessId, phone])` (L266), `@@index([businessId])` (L267).
- **Связи:** `business` Cascade; обратно `vehicles` (1:N, `Vehicle.contactId` → **Restrict**), `appointments` (1:N, `Appointment.contactId` → **Restrict**).
- **Используется:** `src/crm/routes/contacts.routes.ts` (CRUD; удаление блокируется, если есть записи — L120–L124).

#### `Employee` — L270–L281

**Назначение:** сотрудник (мастер) бизнеса — ресурс для записи.

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `businessId` | String | FK → `Business`, **Cascade** (L277) |
| `name` | String | |
| `specialization` | String? | |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Индексы:** `@@index([businessId])` (L280).
- **Связи:** `business` Cascade; обратно `appointments` (1:N, FK → **Restrict**).
- **Используется:** `src/crm/routes/employees.routes.ts` (удаление проверяет записи — L93–L98).

#### `Service` — L283–L294

**Назначение:** услуга бизнеса и её длительность — слоты расчёта записи.

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `businessId` | String | FK → `Business`, **Cascade** (L290) |
| `name` | String | |
| `durationMinutes` | Int | `60` |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Индексы:** `@@index([businessId])` (L293).
- **Связи:** `business` Cascade; обратно `appointments` (1:N → **Restrict**).
- **Используется:** `src/crm/routes/services.routes.ts`, `src/appointments/routes.ts` (валидация слота L118, L129).

#### `Vehicle` — L296–L311

**Назначение:** автомобиль, привязанный к контакту (домен автосервиса).

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | String | PK, cuid |
| `businessId` | String | FK → `Business`, **Cascade** (L305) |
| `contactId` | String | владелец-контакт, FK → `Contact`, **Restrict** (L306) |
| `make`, `model` | String | |
| `plate` | String? | |
| `createdAt`/`updatedAt` | DateTime | стандарт |

- **Индексы:** `@@index([businessId])` (L309), `@@index([contactId])` (L310).
- **Связи:** `business` Cascade, `contact` Restrict; обратно `appointments` (1:N → **Restrict**).
- **Используется:** `src/crm/routes/vehicles.routes.ts` (удаление проверяет записи — L149–L154).

#### `Appointment` — L313–L336

**Назначение:** запись (booking) на услугу: контакт + опциональные сотрудник/услуга/автомобиль, окно времени и статус.

| Поле | Тип | Ограничения | FK (onDelete) |
|---|---|---|---|
| `id` | String | PK, cuid | — |
| `businessId` | String | | → `Business` **Restrict** (L327) |
| `contactId` | String | | → `Contact` **Restrict** (L328) |
| `employeeId` | String? | nullable | → `Employee` **Restrict** (L329) |
| `serviceId` | String? | nullable | → `Service` **Restrict** (L330) |
| `vehicleId` | String? | nullable | → `Vehicle` **Restrict** (L331) |
| `status` | String | значения — в `src/crm/templates` (как ключи счётчиков, `businesses.routes.ts` L167) | — |
| `startsAt`, `endsAt` | DateTime | NOT NULL | — |
| `source` | String | `manual` (`manual \| agent` — «фаза 2», L323) | — |
| `note` | String? `@db.Text` | | — |
| `createdAt`/`updatedAt` | DateTime | стандарт | — |

- **Индексы (L333–L335):** `@@index([businessId, startsAt])`, `@@index([businessId, employeeId, status])`, `@@index([contactId])`.
- **Связи:** 5 FK, **все Restrict** — самая «защищённая» таблица: её строки не дают каскадно удалить ни бизнес, ни контакт, ни сотрудника, ни услугу, ни автомобиль.
- **Используется:** `src/appointments/routes.ts` (CRUD с проверкой принадлежности объектов бизнесу — L41–L295), `src/appointments/service.ts` (лимиты), `src/crm/routes/journal.routes.ts` L58, счётчики в `contacts/employees/services/vehicles/businesses.routes.ts`.

---

## 5. Relationship map и доменные группы

### 5.1 Mermaid ER-диаграмма (все 17 моделей)

Стрелки ниже — **реальные FK из `schema.prisma`** с кардинальностью «1 → N»; `onDelete`-правила указаны в подписях (`C`=Cascade, `S`=SetNull, `R`=Restrict).

```mermaid
erDiagram
    User ||--o{ TwilioAccount : "owner C"
    User ||--o{ PhoneNumber : "owner C"
    User ||--o{ ExternalLlmModel : "owner C"
    User ||--o{ Agent : "owner C"
    User ||--o{ Call : "owner C"
    User ||--o{ Business : "creator C"
    User ||--o{ BusinessMember : "member C"
    TwilioAccount ||--o{ PhoneNumber : "account S"
    SaasNumber ||--o{ PhoneNumber : "pool S"
    TtsConfig ||--o{ Agent : "pipeline S"
    ExternalLlmModel ||--o{ Agent : "custom llm S"
    Business ||--o{ Agent : "tenant R"
    Business ||--o{ BusinessMember : "membership C"
    Business ||--o{ Contact : "C"
    Business ||--o{ Employee : "C"
    Business ||--o{ Service : "C"
    Business ||--o{ Vehicle : "C"
    Business ||--o{ Appointment : "R"
    PhoneNumber ||--o{ Agent : "default number S"
    PhoneNumber ||--o{ Agent : "reserve number S"
    Agent ||--o{ Call : "S"
    Contact ||--o{ Vehicle : "owner R"
    Contact ||--o{ Appointment : "R"
    Employee ||--o{ Appointment : "R"
    Service ||--o{ Appointment : "R"
    Vehicle ||--o{ Appointment : "R"
    User {
        string id PK
        string email UK
        string googleId UK
    }
    Business {
        string id PK
        string userId FK
        string industry
        json config
    }
    Agent {
        string id PK
        string userId FK
        string businessId FK
        string status
        string llmMode
    }
    Call {
        string id PK
        string userId FK
        string agentId FK
        string twilioCallSid UK
    }
    Appointment {
        string id PK
        string businessId FK
        string contactId FK
        string startsAt
        string endsAt
    }
    GatewayLlmModel {
        string id PK
        string modelId UK
    }
    CarrierForwardCode {
        string id PK
        string carrier UK
    }
```

**Связи-ссылки БЕЗ FK (логические, не отображены стрелками):**

| Колонка | Куда «указывает» | Следствие |
|---|---|---|
| `Agent.llmGatewayModelId` (L152) | `GatewayLlmModel.modelId` | проверяется только в коде (`agents.routes.ts` L101); удаление строки Gateway не ломает FK, но может «осиротить» конфиг |
| `Agent.ttsVoices`-ключи (L148) | `TtsConfig.id` \| `"default"` | JSON без ссылочной целостности |
| `TtsConfig.fallbackPipelineId` (L135) | другая строка `TtsConfig` | NULL = нет фолбэка; валидация в коде (`agents.routes.ts` L604) |
| `SaasNumber.assignedUserId` (L76) | `User.id` | строка-владелец пул-номера, FK нет |
| `Call.phoneNumberId` (L190) | `PhoneNumber.id` | есть `@@index`, FK нет — номер может быть удалён, а ссылка останется |
| `TwilioAccount.recordingConfigId` / `transcriptionConfigId`, `Agent.recordingConfigId` / `transcriptionConfigId` | не в схеме (строки-конфиги) | свободные строки |

### 5.2 Доменные группы

| Домен | Таблицы | Назначение |
|---|---|---|
| **Identity** | `User` | аккаунт Google OAuth; корень владельца персональных данных |
| **Telephony** | `TwilioAccount`, `PhoneNumber`, `SaasNumber`, `CarrierForwardCode` | субаккаунты Twilio и номера (свои + пул CallMax), справочник кодов переадресации операторов |
| **LLM / TTS** | `ExternalLlmModel`, `GatewayLlmModel`, `TtsConfig` | BYO-LLM пользователя, белый список AssemblyAI Gateway, платформенный реестр TTS |
| **Agents / Calls** | `Agent`, `Call` | конфигурация голосового каскада и журнал телефонных сессий (стенограммы, аудио) |
| **CRM** | `Business`, `BusinessMember`, `Contact`, `Employee`, `Service`, `Vehicle`, `Appointment` | мультиарендаторский CRM: бизнес, членство, контакт-книга, ресурсы, запись |

Пересечения доменов: `Agent` — мост между telephony/LLM и CRM (`businessId`); `Call` — между agents и CRM (журнал через `agent.businessId`).

---

## 6. Migration history и рабочий процесс

### 6.1 Общие факты

- **18 миграций** в `backend/prisma/migrations/` (порядок = хронологический по префиксу даты). `migration_lock.toml` → `provider = "postgresql"` (L3).
- Формат миграций — обычные SQL-файлы `migration.sql`; часть содержат data-часть (seed/backfill/данные-миграции), не только DDL.
- **Live-статус (2026-12-09):** `npx prisma migrate status` → «18 migrations found», «Database schema is up to date!», БД — **`callmax_dev`** (см. §11).

### 6.2 Хронология (все 18, с сути изменений)

| # | Миграция (путь `backend/prisma/migrations/…`) | Что делает |
|---|---|---|
| 1 | `20260817000000_init` | первая таблица `User` + уникальные `email`, `googleId` |
| 2 | `20260827053655_add_stage1_media_streams` | **основа схемы:** `TwilioAccount`, `PhoneNumber`, `ExternalLlmModel`, `Agent`, `Call` + все их FK/индексы (включая самосвязи номер↔агент) |
| 3 | `20260827123908_add_agent_published_config` | `Agent.publishedAt`, `publishedConfig JSONB` (снапшот публикации) |
| 4 | `20260827133749_add_agent_max_duration` | `Agent.maxDurationSeconds` default `180` |
| 5 | `20260907124649_add_caller_name_lookup` | `PhoneNumber.callerNameLookup` default `false` |
| 6 | `20260914113817_add_call_details_country_caller_cost` | `Call.fromCountry`, `callerName`, `cost`, `costUnit` |
| 7 | `20260916153711_add_agent_media_flags` | `Agent.callTranscript`, `recordingConfigId`, `transcriptionConfigId`; `Call.twilioRecordingSid` |
| 8 | `20260929120000_add_gateway_llm_models` | таблица `GatewayLlmModel` + **seed 10 моделей** Gateway |
| 9 | `20261010133303_idx_recording_sid` | индекс `Call_twilioRecordingSid_idx` |
| 10 | `20261012_multi_subaccount` | **наблюдаемость-изменение:** снят `UNIQUE(TwilioAccount.userId)` → уникальность `userId+accountSid`, индекс по `accountSid`, колонки recording/transcription-config |
| 11 | `20261108133957_saas_pool_and_carrier_codes` | таблицы `SaasNumber`, `CarrierForwardCode` + **seed 8 операторов**; `PhoneNumber.source` (default `own_twilio`), `PhoneNumber.saasNumberId`, `Agent.clientNumber`; FK SetNull |
| 12 | `20261110120000_remove_agentrouter_llm_models` | **data-миграция:** агенты на AgentRouter-моделях → `llmMode='managed'`, `status='draft'`, затем `DELETE` строк `ExternalLlmModel` с host `%agentrouter%` |
| 13 | `20261120060925_voice_cascade_tts` | таблица `TtsConfig` + **seed 2 строк**; `Agent.keyterms`, `languageCodes`, `ttsConfigId` (FK SetNull), `voiceEngine`; `llmMode` default → `gateway`; backfill `managed → gateway` |
| 14 | `20261122_add_agent_fallback_models` | `Agent.fallbackModelIds TEXT[]`, `circuitBreaker` |
| 15 | `20261125_drop_legacy_voice` | удалены `Agent.assemblyAgentId`, `Agent.voiceEngine` + их unique-индекс (легаси Voice Agent API) |
| 16 | `20261130070131_tts_pipeline_params_and_agent_voices` | `TtsConfig.params/allowCrossProviderFallback/fallbackPipelineId`; `Agent.ttsVoices JSONB` + backfill из `Agent.voice` |
| 17 | `20261201130449_drop_agent_voice` | удалена `Agent.voice` (наследие до каскада TTS) |
| 18 | `20261206063741_crm_v1` | **CRM:** `Business`, `BusinessMember`, `Contact`, `Employee`, `Service`, `Vehicle`, `Appointment` + `Agent.businessId` (FK Restrict) + все FK/уникальности/индексы CRM |

Наблюдаемая эволюция: сначала minimal `User` → крупный media-streams-базис → итеративные «мелкие» аддитивные миграции (колонки/индексы) → переезды voice/LLM-цепочек (с чисткой легаси колонок) → CRM как отдельный крупный блок.

### 6.3 Операционный процесс (как написано в репозитории)

| Этега | Команда | Где прописано |
|---|---|---|
| Локальная разработка | `npx prisma migrate dev` / `npm run db:migrate` | `backend/package.json` L12; README L121 |
| Генерация клиента | `prisma generate` / `npm run db:generate` | `backend/package.json` L9, L11 |
| Применение без создания | `npx prisma migrate deploy` / `npm run db:deploy` | `backend/package.json` L8, L13 |
| На деплое | pre-deploy `npx prisma migrate deploy` | README L68, L77; `start`-скрипт L8 |
| Прод-данные | значения `DATABASE_URL` — в Railway Dashboard, не в репо | `.env.example` L29–L32 |

Особенность (из README L142): владелец заявлял схему «dev = prod» и указывал, что `migrate dev` из `backend/` применяет миграцию сразу к общей БД; **по факту на 2026-12-09 `DATABASE_URL` указывает на `callmax_dev`** (§11) — расхождение между документацией и текущим состоянием.

---

## 7. Multi-tenancy как реализована на самом деле

### 7.1 Две оси принадлежности

| Ось | Колонки | Кто попадает | Механизм |
|---|---|---|---|
| **Владение пользователем** | `userId` в `TwilioAccount`, `PhoneNumber`, `ExternalLlmModel`, `Agent`, `Call`, `Business`, `BusinessMember` | вся «персональная» часть: аккаунты Twilio, номера, BYO-LLM, агенты, звонки, созданные бизнесы | FK → `User` (Cascade) + фильтрация `where: { userId: req.userId }` в роутах |
| **Членство в бизнесе** | `businessId` в `Business`, `BusinessMember`, `Contact`, `Employee`, `Service`, `Vehicle`, `Appointment`, плюс опциональный `Agent.businessId` | данные CRM-арендатора | строка `BusinessMember(businessId, userId)` (уникальная) + проверка `requireMembership` |

### 7.2 Покрытие `businessId`

- **Есть `businessId`:** `Business` (self), `BusinessMember`, `Contact`, `Employee`, `Service`, `Vehicle`, `Appointment`, `Agent` (nullable).
- **Нет `businessId`:** `User`, `TwilioAccount`, `PhoneNumber`, `SaasNumber`, `CarrierForwardCode`, `ExternalLlmModel`, `GatewayLlmModel`, `TtsConfig`, **`Call`**. Звонок принадлежит бизнесу только косвенно — через `Call.agentId → Agent.businessId` (это напрямую используется журналом, §8.7).
- `Agent.businessId` — nullable: «свободные» агенты пользователя живут вне бизнеса (журнал подхватывает их только если у пользователя ровно один бизнес, §8.7).

### 7.3 Проверки на уровне приложения (app-level), не БД

- **Персональные роуты:** почти все выборки фильтруются по владельцу — `findFirst({ where: { id, userId: req.userId! } })` (`agents.routes.ts` L122, L282, L533; `twilio.routes.ts` L174, L201, L225, L254; `llmModels.routes.ts` L54, L106; `twilioMedia.routes.ts` L871, L891, L908, L923, L948).
- **CRM-роуты:** сначала `requireMembership(businessId, userId)` (`src/crm/services/membership.ts` L11 — ищет строку `BusinessMember`), затем все запросы несут `businessId` в `where`: `appointment.findUnique({ where: { id, businessId } })` (`appointments/routes.ts` L184, L273, L290), `contact.update({ where: { id, businessId } })` (`contacts.routes.ts` L109) и т.д.
- **Кросс-проверки при записи:** перед созданием/обновлением записи проверяется, что контакт/сотрудник/услуга/автомобиль принадлежат тому же бизнесу (`appointments/routes.ts` L41–L64, L199–L229; `vehicles.routes.ts` L70, L122).
- **Отсутствие проверок на уровне БД (факт):** во **всех 18 миграциях нет** `ROW LEVEL SECURITY`, `CHECK`-констрейнтов, триггеров и представлений (grep по `backend/prisma/migrations` — 0 совпадений); `schema.prisma` не содержит ничего подобного. **RLS не существует — изоляция тенантов обеспечивается исключительно кодом приложения.**

### 7.4 Ограничения схемы для multi-tenancy (наблюдения)

- Нет FK/проверки, связывающей `Agent.businessId` с `BusinessMember`: агента можно назначить на бизнес, членом которого пользователь не является, — схема этого не запрещает (код — да: `businesses.routes.ts` L198–L203 фильтрует `userId`).
- `Call` не имеет `businessId` → владение звонком всегда `userId`, а не бизнес; при смене членства/владельца журнальная привязка пересчитывается на лету.
- `Business.userId` (создатель) и `BusinessMember` (источник истины доступа, L223) могут разойтись — код это признаёт комментарием, но не нормализует.
- Удаление `User` каскадно уносит бизнесы, но `Appointment.businessId` = Restrict → **пользователь с записями в CRM не может быть удалён на уровне БД** (каскад упрётся в Restrict).

---

## 8. Целостность, безопасность и жизненный цикл данных

### 8.1 Сводная матрица `onDelete` (все FK в схеме)

| Родитель | → Потомок | Правило | Схема |
|---|---|---|---|
| `User` | `TwilioAccount`, `PhoneNumber`, `ExternalLlmModel`, `Agent`, `Call`, `Business`, `BusinessMember` | **Cascade** | L39, L59, L103, L173, L210, L229, L248 |
| `TwilioAccount` | `PhoneNumber.twilioAccountId` | **SetNull** | L60 |
| `SaasNumber` | `PhoneNumber.saasNumberId` | **SetNull** | L61 |
| `Business` | `BusinessMember`, `Contact`, `Employee`, `Service`, `Vehicle` | **Cascade** | L247, L262, L277, L290, L305 |
| `Business` | `Agent.businessId`, `Appointment.businessId` | **Restrict** | L174, L327 |
| `ExternalLlmModel` | `Agent.externalLlmModelId` | **SetNull** | L175 |
| `TtsConfig` | `Agent.ttsConfigId` | **SetNull** | L176 |
| `PhoneNumber` | `Agent.defaultNumberId`, `Agent.reserveNumberId` | **SetNull** | L177, L178 |
| `Agent` | `Call.agentId` | **SetNull** | L211 |
| `Contact` | `Vehicle.contactId`, `Appointment.contactId` | **Restrict** | L306, L328 |
| `Employee` / `Service` / `Vehicle` | `Appointment.*` | **Restrict** | L329–L331 |

Все FK в SQL имеют `ON UPDATE CASCADE` (стандарт Prisma); `ON DELETE` — ровно как выше.

**Следствия для жизненного цикла:**
- Удаление `Business` возможно, только если нет `Appointment` **и** нет привязанных `Agent` (оба Restrict); при этом `Contact/Employee/Service/Vehicle` удалятся каскадно.
- Контакт с записями/автомобилями не удалить (Restrict ×2) — код дополнительно проверяет счётчик записей перед `delete` (`contacts.routes.ts` L120–L124).
- Потеря агента/номера/модели/пайплайна обнуляет ссылки (`SetNull`), а не роняет операцию.

### 8.2 Секреты и шифрование

| Что | Где хранится | Как |
|---|---|---|
| Twilio auth token | `TwilioAccount.authTokenEnc` (+`authTokenLast4`) | AES-256-GCM в приложении, ключ из `SESSION_SECRET` (комментарий схемы L32, `utils/crypto.ts`) |
| API-ключ BYO LLM | `ExternalLlmModel.apiKeyEnc` (+`apiKeyLast4`) | то же (L99) |
| Gemini / AssemblyAI / Twilio platform-ключи | **не в БД** | env (`GEMINI_PLATFORM_API`, `ASSEMBLYAI_API_KEY`, `CALLMAX_TWILIO_*`) — `TtsConfig` намеренно без колонок ключей (L124) |
| Пароли | отсутствуют | `User` — чистый Google OAuth (L10) |

Стенограммы/PII в БД **не шифруются** — хранятся открытым текстом в `Call` / `Contact` / `User` (полагаемся на управляемую Postgres-БД и контроль доступа на уровне приложения).

### 8.3 PII, стенограммы, запись: временные URL vs ключи R2

- `Call.transcriptText` (TEXT) + `Call.timelineJson` (JSONB сегменты) — контент звонка; `from`/`to`/`callerName`/`fromCountry` — PII; `Contact.name`/`phone`, `User.email`/`name`/`avatarUrl` — PII.
- **Разделение аудио намеренное:** `audioUrlTransient` — временная ссылка Twilio (истекает), `recordingR2Key` — постоянный ключ объекта в R2; `twilioRecordingSid` — идентификатор записи Twilio (уникального индекса нет, только `@@index`, L218).
- API-жизненный цикл: удаление записи звонка обнуляет и SID, и transient-URL (`twilioMedia.routes.ts` L902); удаление стенограммы — `transcriptText: null, timelineJson: Prisma.DbNull` (L912); массовое удаление звонков по `userId` (L948). Очистка R2-объекта по ключу в этом коде не видна — **не проверено**, см. §9.

### 8.4 JSON-поля (JSONB)

| Поле | Nullability | Содержимое |
|---|---|---|
| `CarrierForwardCode.codes` | NOT NULL | `[{code, kind}]` |
| `Business.config` | NOT NULL | `BusinessConfig` (шаблоны `src/crm/templates`) |
| `Agent.ttsVoices` | NOT NULL default `'{}'` | карта `TtsConfig.id \| "default" → voice` |
| `Agent.publishedConfig` | nullable | key-free снапшот последней публикации |
| `Call.timelineJson` | nullable | сегменты таймлайна (записывается `updateMany`, L524) |
| `TtsConfig.params` | nullable | параметры TTS-пайплайна per-provider |

### 8.5 Отсутствие enum-типов и CHECK-ограничений

Все «перечислимые» значения (`Agent.status`, `Agent.llmMode`, `Agent.direction`, `Agent.fallbackStrategy`, `Call.status`, `Call.direction`, `PhoneNumber.status/source`, `SaasNumber.status`, `TtsConfig.type/provider`, `BusinessMember.role`, `Business.industry`, `Appointment.status/source`) — колонки `TEXT`, допустимые значения зафиксированы **только комментариями в `schema.prisma`**. На уровне БД ничего не мешает записать произвольную строку; валидация целиком в коде (валидаторы `src/validators`, шаблоны CRM). Enum-типов Prisma (`enum`) в проекте — ноль.

### 8.6 Индексы и уникальности (сводно)

- **Уникальные:** `User.email`, `User.googleId`, `TwilioAccount(userId, accountSid)`, `PhoneNumber.twilioSid`, `PhoneNumber(userId, phoneNumber)`, `SaasNumber.phoneNumber`, `CarrierForwardCode.carrier`, `ExternalLlmModel(userId, name)`, `GatewayLlmModel.modelId`, `TtsConfig.name`, `Call.twilioCallSid`, `BusinessMember(businessId, userId)`, `Contact(businessId, phone)`.
- **Составные индексы** есть только у `Appointment` (`[businessId, startsAt]`, `[businessId, employeeId, status]`) — под фактические запросы расписания.
- **FK-колонки без индекса** (по SQL миграций): `PhoneNumber.twilioAccountId`, `PhoneNumber.saasNumberId`, `Agent.externalLlmModelId`, `Agent.defaultNumberId`, `Agent.reserveNumberId`, `Appointment.serviceId`, `Appointment.vehicleId` (и `Appointment.employeeId` — только как 2-й столбец составного индекса). Для текущих объёмов это незаметно; при росте — кандидаты (§9).
- Первичные ключи — `TEXT` (cuid): кластеризованный индекс по PK; сортировки по времени в запросах покрываются явными индексами (`@@index([createdAt])` у `Call` и составные у `Appointment`).

### 8.7 Журнал CRM: считается из `Call` + `Appointment` (подтверждено)

`src/crm/routes/journal.routes.ts` (L44–L62): события журнала = `Call.findMany({ where: { userId, createdAt: { gte }, agent: { is: { businessId } } } })` **плюс** звонки без агента, но только если у пользователя ровно один бизнес (L51: `businessCount === 1`, `agent: { is: { businessId: null } }`), и `Appointment.findMany({ where: { businessId, startsAt: { gte, lte } } })`. То есть «журнал = calls + appointments» **всё ещё верно**, с оговоркой-эвристикой для одинокого бизнеса. Никакой отдельной таблицы журнала нет — он вычисляется на лету.

---

## 9. Пробелы и технический долг (отделён от фактов)

Ниже — только наблюдения, **без** плана проектирования или внедрения.

1. **FK-less ссылки** (см. таблицу §5.1): `Call.phoneNumberId` (индекс есть, FK нет — удалённый номер оставит битую ссылку), `Agent.llmGatewayModelId`, `TtsConfig.fallbackPipelineId`, `SaasNumber.assignedUserId`, `*ConfigId`-строки у `Agent`/`TwilioAccount`. Целостность держится только на коде.
2. **Строки вместо enum** (§8.5): нет ни enum-типов Prisma, ни CHECK-ов — «грязный» статус возможен на уровне БД.
3. **Нет транзакций:** `prisma.$transaction` не используется нигде; многошаговые записи (удаление номера: отвязать агентов → освободить пул → удалить, `twilio.routes.ts` L257–L266; создание записи: серия проверок → `create`) не атомарны — при сбое между шагами возможны частичные состояния.
4. **`updatedAt` пишет только клиент Prisma:** прямые SQL-вставки (сиды) получают `CURRENT_TIMESTAMP` в момент миграции; любая будущая вставка мимо Prisma не будет обновлять `updatedAt`.
5. **`BusinessMember` без `updatedAt`** — единственная модель без него (L241–L252); при смене роли («v1: только owner») история изменений не фиксируется.
6. **Двойное владение `Agent`:** `userId` (Cascade) + `businessId` (Restrict) — при удалении пользователя каскад уйдёт в `Business` и упрётся в записи/агентов; при этом членство (`BusinessMember`) и владелец (`Business.userId`) не синхронизируются.
7. **`Call` без `businessId`** → эвристика журнала «только если бизнес один» (§8.7): при втором бизнесе «бесхозные» звонки исчезают из журнала.
8. **Индексные пробелы FK** (§8.6): `serviceId`/`vehicleId` у `Appointment`, `externalLlmModelId`/`defaultNumberId`/`reserveNumberId` у `Agent`, `saasNumberId`/`twilioAccountId` у `PhoneNumber`.
9. **Документация против реальности:** README L142 и `AGENTS.md` утверждают «БД: dev = prod», тогда как `.env.example` L15 и live-проверка 2026-12-09 показывают `callmax_dev` (§10). Статус прод-БД не проверялся — утверждать «dev=prod» или «dev≠prod» сейчас одинаково безосновательно.
10. **Не проверено:** удаляется ли объект R2 по `recordingR2Key` при удалении звонка (в просмотренном коде `twilioMedia.routes.ts` видно только обнуление колонок); существуют ли внешние процессы (Railway-джобы), читающие/пишущие БД мимо Prisma.
11. **Принятие данных в БД:** пул `SaasNumber` и справочники сидятся вручную/миграциями; админских таблиц и guard-триггеров на «1 номер = 1 тенант» нет — инвариант держится на `updateMany` с условием `status: "free"` (`saasNumbers.routes.ts` L31).

---

## 10. Оговорки по окружениям (секреты не раскрываются)

- **Проверенное окружение (2026-12-09):** `backend/.env` → БД **`callmax_dev`**, схема `public`, хост публичного TCP-proxy Railway `altaria.proxy.rlwy.net:52182` (также указан в README L102). Логин/пароль и полный `DATABASE_URL` в отчёт не выносятся.
- **`.env.example`** (L10–L22) описывает dev-варианты: A) TCP-proxy → `callmax_dev` (рекомендуемый), B) `railway run` через internal host, C) локальный Postgres. Линия L15 прямо предупреждает: «dev-БД — callmax_dev, НЕ railway». Prod-значения, по замыслу файла, живут только в Railway Dashboard (L29–L37), в репо их нет.
- **Прод-окружение не проверялось:** доступа к Railway Dashboard/прод-БД в рамках этого отчёта не было. Состояние прод-БД (версия схемы, наличие 18 миграций, данные) — **неизвестно и не утверждается**.
- **Устаревшие/противоречивые записи:** README L142 («БД: dev = prod, решение владельца, 06.12.2026») и аналогичный тезис в `AGENTS.md` («dev `backend/.env` … указывает на ту же prod-БД») противоречат текущему `.env` (живой факт: `callmax_dev`). `.env.example` L15 при этом пишет про `callmax_dev` как dev-БД. **Факт: сегодняшний dev-URL ведёт на `callmax_dev`; является ли `callmax_dev` и «продом» — неизвестно.**
- Секреты (`SESSION_SECRET`, `ASSEMBLYAI_API_KEY`, `GEMINI_PLATFORM_API`, Twilio-токены, пароли) в отчёт не включались; в репозитории они не хранятся (кроме placeholder'а в `.env.example` L18 и закомментированного примера internal-URL L20 — это шаблон, не текущие креды).

---

## 11. Verification (что именно проверено и как)

Все команды выполнены **2026-12-09**, в каталоге `C:\Users\gel\Documents\assemblyai\backend`, **read-only** (никаких записей, миграций, сидов, деплоев не выполнялось; изменён только этот файл отчёта).

### 11.1 Live-проверки против БД (выполнены сегодня)

| # | Команда | Фактический результат |
|---|---|---|
| 1 | `npx prisma migrate status` | `Datasource "db": PostgreSQL database "callmax_dev", schema "public" at "altaria.proxy.rlwy.net:52182"`; `18 migrations found in prisma/migrations`; **`Database schema is up to date!`** |
| 2 | `npx prisma db pull --print` (вывод отфильтрован на строки `model …`) | **17 моделей**, список побайтово совпадает с `schema.prisma`: `User, TwilioAccount, PhoneNumber, SaasNumber, CarrierForwardCode, ExternalLlmModel, GatewayLlmModel, TtsConfig, Agent, Call, Business, BusinessMember, Contact, Employee, Service, Vehicle, Appointment` — дрейфа схемы относительно БД нет |
| 3 | Read-only `SELECT count(*)` по всем 17 таблицам через `PrismaClient.$queryRawUnsafe` (только SELECT, значения из env-файла) | см. таблицу ниже — **подтверждает и расширяет** прежний probe (7 пустых таблиц → теперь видно все 17) |
| 4 | Чтение `node_modules/prisma/package.json` и `node_modules/@prisma/client/package.json` | `6.19.3` и `6.19.3` |
| 5 | grep `vi.mock(.*(db\/client\|@prisma)` в `backend/test/*.test.ts` | тесты мокают `../src/db/client.js` (напр. `crm.staff.test.ts` L18, `agents.routes.test.ts` L36 и др.) — живую БД в тестах не трогают |

**Row counts в `callmax_dev` (2026-12-09):**

| Таблица | Строк | Таблица | Строк |
|---|---|---|---|
| `User` | 0 | `CarrierForwardCode` | **8** (сид операторов) |
| `TwilioAccount` | 0 | `GatewayLlmModel` | **10** (сид Gateway-моделей) |
| `PhoneNumber` | 0 | `TtsConfig` | **2** (сид TTS-пайплайнов) |
| `SaasNumber` | 0 | `ExternalLlmModel` | 0 |
| `Agent` | 0 | `Business` | 0 |
| `Call` | 0 | `BusinessMember` | 0 |
| `Contact` | 0 | `Employee` | 0 |
| `Service` | 0 | `Vehicle` | 0 |
| `Appointment` | 0 | | |

То есть: **данные-таблицы пусты, наполнены только 3 справочника-сида**. Прежний известный probe (18 применённых миграций; 0 строк в `Business, BusinessMember, Contact, Employee, Service, Vehicle, Appointment`) — **подтверждён и дополнен** (добавились `User`, `Agent`, `Call` и пр. = 0).

### 11.2 Выводы из кода (static, без живой БД)

- Всё о содержимом моделей, FK/`onDelete`, уникальностях, индексах, конвенциях — из полного чтения `backend/prisma/schema.prisma` (336 строк) и всех 18 `migration.sql`.
- Использование моделей — из grep `prisma.<model>.` по `backend/src` (173 совпадения; перечисленные в §4 файлы/строки — результат этого grep, а не выполнение кода).
- Отсутствие `$transaction` — grep `prisma\.$transaction` по репозиторию: **0 совпадений**.
- Отсутствие RLS/CHECK/триггеров/представлений — grep по `backend/prisma/migrations` (`ROW LEVEL SECURITY|CHECK \(|TRIGGER|CREATE VIEW`): **0 совпадений**.
- Журнал из `Call`+`Appointment` — чтение `src/crm/routes/journal.routes.ts` L44–L62.
- Prisma-документация для общих понятий **не привлекалась**: все утверждения о поведении Prisma в отчёте опираются на установленную в проекте версию 6.19.3 и на SQL самих миграций (файлы миграций — производная Prisma и потому надёжный источник фактов о реальной схеме БД).

### 11.3 Не проверялось / не утверждается

- **Production-БД:** состояние схемы, данные, версии миграций — не проверялись (доступа нет), ничего о ней не утверждается.
- Фактическое выполнение `migrate deploy` на Railway-деплое (только прописано в `package.json`/README).
- Поведение шифрования `utils/crypto.ts` в рантайме (код прочитан, не выполнялся).
- Удаление объектов R2 и любые внешние процессы, пишущие в БД мимо Prisma (см. §9.10).

---

*Отчёт составлен по состоянию на 2026-12-09. Единственный изменённый файл — `docs/database-schema-specification.md`.*
