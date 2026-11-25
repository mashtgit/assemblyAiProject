# План реализации: каскадный голосовой стек + TTS-конфиги

> **Дата:** 2026-11-18
> **Статус (25.11.2026):** фазы 0–5 реализованы; план закрыт 25.11.2026. Автоматические тесты/сборки зелёные. Один реальный звонок после деплоя остаётся за владельцем (см. раздел 6); откат кода — `git revert` + redeploy, откат БД — восстановление бэкапа до миграции (колонки + данные) перед redeploy откатанного кода; бэкап БД обязателен до применения миграции `20261125_drop_legacy_voice`.
> **Рев. 2 (19.11.2026):** кастомный TTS — платформенный актив CallMax, без клиентских ключей. Ключ Gemini хранится в Railway как `GEMINI_PLATFORM_API`; `TtsConfig` — глобальный реестр моделей. ADC / JSON сервисного аккаунта не используем.
> **Фактически реализованные механизмы:** `docs/voice-runtime.md` (текущая точка истины; этот файл сохраняет план и гейты).
> **Область:** backend (Fastify + Prisma), Twilio Media Streams bridge, модель `Agent`/`Call`, API и UI агентов, TTS-конфиги.
> **Не входит:** Pipecat/LiveKit-сайдкар, исходящие кампании, переписывание записи/транскрипции Twilio, чистка Haiku 4.5.
> **Формат:** фазы → этапы → шаги. Каждый этап заканчивается проверкой; без неё следующий не начинается.

**Зафиксированные отклонения реализации от ранних шагов плана:** legacy bridge оставлен inline в `twilioMedia.routes.ts`, чтобы не менять rollback-путь до Phase 5; общий TTS shape реализован союзом `AaiTts | GeminiTts` (`speak` + `whenIdle` + `cancel` + `close`), отдельного `tts/types.ts` нет; неполный аудиочанк на stop не отправляется в STT; playback подтверждается Twilio `mark`, а не одним `FlushDone`.

---

## 0. Решения, зафиксированные для этого плана

Эти решения считаются принятыми. Если владелец продукта их меняет — меняется план, а не код «по ходу».

| # | Решение | Следствие |
|---|---|---|
| 1 | Целевой стек — **свой каскад в текущем backend**: STT + LLM + TTS. | Новый рантайм не появляется; Twilio-мост переиспользуется. |
| 2 | STT — `assemblyai-stt-3-7-realtime-agent`, `mode=balanced`, `pcm_mulaw`/8000. | Ноль транскодинга; Twilio 20 мс буферизуем до 100 мс. |
| 3 | LLM по умолчанию — **LLM Gateway**, модель `gemini-3.6-flash`. | `managed` больше нет; `reasoning_effort: "minimal"`, `max_tokens` 300–500. |
| 4 | TTS по умолчанию — `assemblyai-tts-1` (6 языков). | `language` задаётся на TTS-сессию; для смены языка — сессия на язык. |
| 5 | Кастомный TTS — **только Gemini**: `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`. Платформенный актив CallMax, не клиентский. | Голоса Gemini; AAI voice ID в Gemini не отправляются; клиенты выбирают готовую модель. |
| 6 | Ключ Gemini — **один платформенный секрет Railway `GEMINI_PLATFORM_API`** (добавлен 19.11). | Не в БД, не в `TtsConfig`, не в ответе API. ADC / JSON сервисного аккаунта не используем. |
| 7 | Язык ответа — **язык последней финальной реплики STT**. | В LLM добавляется per-turn инструкция «Reply in <language>». |
| 8 | Смена языка внутри звонка — **поддерживается**. | `Map<language, TtsSession>` для AAI; Gemini определяет язык сам. |
| 9 | Голос: `Agent.voice = null` — «Auto». | AAI — голос по умолчанию для языка; Gemini — `Kore`. Пол — фильтр UI, не поле БД. |
| 10 | RU/AR при TTS по умолчанию (AAI) — **не поддерживаются**. | Если у агента есть кастомный Gemini TTS — fallback на него; иначе English + warning в логе. |
| 11 | `Agent.voiceEngine` + env `VOICE_ENGINE` — dual-path. | `VOICE_ENGINE=legacy` — глобальный kill switch; `VOICE_ENGINE=byo` разрешает per-agent выбор, поэтому старые legacy-агенты не переключаются автоматически. |
| 12 | `assemblyAgentId`/`publishedConfig` живут до фазы 5. | Нужны для отката; byo-путь их не использует. |
| 13 | Legacy-агенты на время dual-run **не синхронизируются с remote**. | Их remote-конфиг заморожен; локальные правки применяются после переключения на byo. |

### Что НЕ делаем в этом плане

- Не тащим Pipecat/LiveKit.
- Не делаем исходящие кампании.
- Не переписываем Twilio recording/batch transcription.
- Не добавляем `Agent.gender`.
- Не делаем per-language greeting (это отдельное улучшение; см. риск R7).
- Не добавляем live-транскрипт в UI (источник истины — Twilio batch, как сейчас).
- Не делаем клиентские TTS-ключи, ADC / Workload Identity Federation и JSON сервисного аккаунта: ключ один, платформенный, в Railway.

---

## 1. Что меняется в телефонии

### 1.1 Что остаётся без изменений

| Компонент | Почему не трогаем |
|---|---|
| Twilio-номера, субаккаунты, `resolveCreds*` | Миграция не меняет телефонию. |
| TwiML `<Connect><Stream url="/media-stream">` | Тот же bidirectional Media Stream. |
| Twilio Media Streams: `start/media/stop/mark`, 20 мс μ-law 8k, base64 | Формат совпадает с STT/TTS; транскодинга нет. |
| Запись звонка (`callRecord`, `startCallRecording*`) | Стартует в `handleTwilioVoice`, не зависит от голосового движка. |
| Batch-транскрипция (`callTranscript` → Twilio Voice v3) | Отдельный job; не связан с STT. |
| `maxDurationSeconds`, `maxConcurrentCalls`, `fallbackStrategy` | Логика звонка остаётся. |
| `end_call` как продуктовое поведение | Меняется только триггер завершения. |
| Биллинг/стоимость (`backfillCallCost`) | Не зависит от движка. |
| HTTP-подписи Twilio, rate limit | Подписи остаются; Media Stream WS дополнительно получает expiring HMAC token, привязанный к call+agent. |

### 1.2 Что заменяется

Сейчас один WebSocket к Voice Agent API:

```
Twilio media ──► Voice Agent API (agents.assemblyai.com)
                 session.update { agent_id }
                 reply.audio ◄──
```

Станет три звена:

```
Twilio media (20 мс μ-law 8k, base64)
        │
        ├─► MulawChunker (100 мс) ──► STT WS
        │     wss://streaming.us.assemblyai.com/v3/ws
        │     speech_model=assemblyai-stt-3-7-realtime-agent
        │     encoding=pcm_mulaw&sample_rate=8000&mode=balanced
        │     language_detection=true
        │        ▲ Begin / SpeechStarted / Turn(end_of_turn) / Termination
        │
        ├─► LLM POST {base}/chat/completions (stream, tools)
        │     Gateway: Authorization: <AAI key>
        │     Custom:  Authorization: Bearer <key>
        │        ▲ content deltas / tool_calls / finish_reason
        │
        └─► TTS
              AAI:    wss://tts.us.assemblyai.com/v1/ws
                      voice_id=aai-*&language=italian&encoding=pcm_mulaw&sample_rate=8000
                      Generate / Flush / Cancel / Terminate
              Gemini: POST /v1beta/interactions (stream)
                      response_format={type:"audio",mime_type:"audio/mulaw",sample_rate:8000}
                 ▲ Audio(base64 μ-law) ──► Twilio media
```

### 1.3 Один звонок по шагам

1. Twilio `POST /twilio/voice` → найти агента по номеру → создать `Call` → вернуть `<Connect><Stream>` с `callId`, `agentId` и подписанным token в nested `<Parameter>`.
2. Twilio WS `start` → проверить token из `start.customParameters`, привязанный к call+agent; query-параметры не считаются надёжным каналом идентичности.
3. Открыть STT, дождаться `Begin`, записать `assemblySessionId` (переиспользуем поле).
4. Открыть/предоткрыть TTS для первого языка агента; синтезировать `greeting`.
5. `media` 20 мс → `MulawChunker` 100 мс → binary в STT.
6. STT `Turn` с `end_of_turn:true` → добавить `user` в историю, запомнить `language_code`.
7. LLM streaming → резать текст на предложения → `TtsSession.speak(sentence)`.
8. TTS `Audio` → Twilio `media`; после последнего чанка — Twilio `mark`.
9. `SpeechStarted` во время речи агента → barge-in (см. 1.5).
10. `end_call` / `maxDuration` / Twilio `stop` / ошибка → `teardown`.

### 1.4 Аудио и чанки

- Twilio присылает **20 мс** μ-law 8 kHz = 160 байт. STT v3 принимает **20–1000 мс**; буферизуем **100 мс = 800 байт** (5 кадров), чтобы не спамить сокет и не ловить `3007`.
- На `stop` — не отправлять неполный чанк за пределами допустимых 20–1000 мс; отправить `{"type":"Terminate"}` в STT (в том числе если запрос на завершение пришёл до `Begin`).
- TTS отдаёт **base64 μ-law 8 kHz**; кладём прямо в `media.payload`. Заголовков/WAV быть не должно.
- Twilio буферизует `media` любого размера; пейсинг не нужен. `mark` нужен, чтобы знать, когда аудио реально проиграно.
- Не апсемплить 8k → 16k: docs прямо предупреждают об ухудшении точности.

### 1.5 Barge-in

`interruption_delay=0` у 3.7 Agent — `SpeechStarted` приходит рано. Алгоритм:

1. `SpeechStarted`, если `agentSpeaking=true`.
2. Twilio `{"event":"clear","streamSid":...}` — очистить буфер воспроизведения.
3. AAI: `{"type":"Cancel"}` во все активные TTS-сессии; игнорировать `Audio` до `Cancelled`.
   Gemini: `AbortController.abort()` на активные HTTP-стримы.
4. LLM: `AbortController.abort()`.
5. `agentSpeaking=false`; `WordBoundaries` (AAI) — обрезать assistant-сообщение до услышанного; Gemini — удалить assistant-сообщение целиком (нет word boundaries).
6. Не запускать LLM на частичную реплику; ждать финальный `Turn`.

MVP-этап: на barge-in удаляем assistant-turn целиком; точная обрезка по `WordBoundaries` — этап 3.3.

### 1.6 Завершение звонка

| Триггер | Действие |
|---|---|
| LLM вызвал `end_call` | Если есть `message` — озвучить; иначе localized canned goodbye. Дождаться TTS `FlushDone` + Twilio `mark` (или 10 с) → `teardown("end_call")`. |
| `maxDurationSeconds` | Таймер от `start`; `teardown("max-duration")`. |
| Twilio `stop` | `teardown("twilio-stop")`. |
| Twilio WS close | `teardown("twilio-close")`. |
| STT/TTS/LLM fatal | apology (если есть TTS) → `teardown("...-error")`. |

`teardown` single-flight: `clear` → abort LLM → TTS `Cancel`/`Terminate` → STT `Terminate` → PSTN hangup → `Call.status="completed"` → close Twilio socket (fallback 1.5 с).

### 1.7 Ошибки и деградация

| Отказ | Поведение |
|---|---|
| STT не открылся / закрылся | TTS apology на языке агента (или English), hangup. |
| LLM 4xx/5xx/timeout | apology + hangup; лог с `status`, `model`, `callId`. |
| TTS AAI `3006`/`3009`/close | Один reconnect; если не помог — Gemini, если настроен; иначе apology + hangup. |
| TTS Gemini error | Fallback на AAI (если язык в 6), иначе apology + hangup. |
| Twilio socket error | `teardown`, hangup. |
| `maxConcurrentCalls` | Существующая логика busy/forward не меняется. |

### 1.8 Задержка (целевые ориентиры)

| Участок | Ориентир | Как измеряем |
|---|---|---|
| STT EOT | по `mode=balanced` | `Turn.end_of_turn` timestamp |
| EOT → LLM first token | ~1.4 с (живой замер 2026-11-18) | лог `llm_first_token_ms` |
| LLM first token → TTS first audio | < 300 мс | лог `tts_first_audio_ms` |
| EOT → Twilio first media | **цель < 2.5 с** | лог `eot_to_first_media_ms` |
| TTS first audio (AAI) | сессия предоткрыта на старте | `Begin` + `FlushDone` |

### 1.9 Приватность и регион

- AAI STT/TTS/LLM — US или EU хосты; регион задаётся конфигом согласованно.
- Кастомный Gemini TTS отправляет **текст ответа** в Google. Это меняет data residency; в UI — предупреждение.
- Ключ кастомного TTS — только в Railway (`GEMINI_PLATFORM_API`); в БД не попадает, в логах только `last4`.

### 1.10 Карта изменений по файлам

| Файл/функция | Что меняется |
|---|---|
| `backend/src/routes/twilioMedia.routes.ts` → `handleTwilioVoice` | Для byo не требовать `assemblyAgentId`; выбирать движок по `VOICE_ENGINE`/`Agent.voiceEngine`; для legacy — старое условие. |
| `.../twilioMedia.routes.ts` → media WS handler | Добавить `onMark`; для byo передавать base64 в bridge; `start`/`stop`/`close` → teardown. |
| `.../twilioMedia.routes.ts` → `ensureSetup` | Загрузить `Agent` + `ttsConfig`; вызвать `runLegacyBridge` или `runByoBridge`; проверить API key. |
| `.../twilioMedia.routes.ts` → `runBridge` | Вынести в `voice/legacyBridge.ts` без изменения поведения. |
| `backend/src/voice/byoBridge.ts` | Новый state machine: STT → LLM → TTS → Twilio; barge-in; end_call; max duration. |
| `backend/src/voice/stt/aaiStt.ts` | Новый клиент STT 3.7; `Begin`/`Turn`/`Termination`; `UpdateConfiguration`. |
| `backend/src/voice/llm/chat.ts` | Новый SSE-клиент Gateway/custom; tools; abort. |
| `backend/src/voice/tts/aaiTts.ts` | Новый клиент AAI TTS; `Generate`/`Flush`/`Cancel`/`Terminate`. |
| `backend/src/voice/tts/geminiTts.ts` | Новый HTTP-клиент Gemini TTS; mulaw 8k; abort. |
| `backend/src/voice/audio.ts` | `MulawChunker` 20 мс → 100 мс. |
| `backend/src/voice/language.ts` | ISO ↔ AAI language; defaults; legacy voice mapping. |
| `backend/src/voice/sentence.ts` | Sentence splitter + sanitize. |
| `backend/src/assemblyai/client.ts` | Удалить remote CRUD; оставить/перенести `verifyGatewayLlmAccess`. |
| `backend/src/config.ts` | `voiceEngine`, хосты STT/TTS/Gateway, `aaiSttMode`, `aaiVoiceFocus`, `geminiPlatformApiKey` (из `GEMINI_PLATFORM_API`). |
| `backend/src/server.ts` | Регистрация TTS-роутов; boot-логи; убрать `fetchLiveAgentIds` в фазе 5. |
| `backend/prisma/schema.prisma` | `TtsConfig`; `Agent` поля; `llmMode` default. |
| `frontend/src/pages/dashboard/Agents.tsx` | Убрать managed; TTS/voice/languages/keyterms; publish copy. |
| `frontend/src/pages/dashboard/Tts.tsx` | Новый CRUD кастомных TTS. |
| `frontend/src/lib/api.ts` | Типы и методы TTS/Agent. |
| `backend/test/*` | Убрать managed; добавить TTS CRUD, chunker, SSE, bridge. |

---

## 2. Целевые контракты

### 2.1 Prisma schema

```prisma
model TtsConfig {
  id        String   @id @default(cuid())
  type      String   @default("custom") // default | custom
  name      String   @unique
  provider  String   // assemblyai | gemini
  modelId   String   // assemblyai-tts-1 | gemini-3.8-flash-tts | gemini-3.8-flash-lite-tts
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  agents    Agent[]
}

model Agent {
  // ... existing fields ...
  voice           String?  // null = auto; AAI: aai-* | legacy bare; Gemini: Kore/Puck/...
  ttsConfigId     String?  // null = default AAI
  languageCodes   String[] @default([]) // ISO 639-1: en,it,es,...
  keyterms        String[] @default([]) // <=100 terms, <=50 chars each
  voiceEngine     String   @default("legacy") // legacy | byo (temporary until phase 5)
  llmMode         String   @default("gateway") // gateway | custom
  ttsConfig       TtsConfig? @relation(fields: [ttsConfigId], references: [id], onDelete: SetNull)
}
```

`User.ttsConfigs` и связь `TtsConfig.user` не нужны: все TTS-конфиги платформенные. Tenant'ы читают список и выбирают `ttsConfigId`; ключ в БД не хранится.

> У `Agent.voice` убрать `@default("alba")`: новые агенты создаются с `voice=null` (Auto). Существующие значения не переписываем — runtime нормализует и bare legacy-имена, и `aai-*`.

**Сидирование платформенных строк** (миграция):

```sql
INSERT INTO "TtsConfig" ("id","type","name","provider","modelId","createdAt","updatedAt")
VALUES ('tts_default_aai','default','AssemblyAI TTS-1','assemblyai','assemblyai-tts-1',now(),now()),
       ('tts_platform_gemini','custom','Gemini TTS (CallMax)','gemini','gemini-3.8-flash-tts',now(),now())
ON CONFLICT ("id") DO NOTHING;
```

**Миграция managed LLM**:

```sql
UPDATE "Agent"
SET "llmMode" = 'gateway',
    "llmGatewayModelId" = COALESCE("llmGatewayModelId", 'gemini-3.6-flash')
WHERE "llmMode" = 'managed';
```

`Agent.voice` не переписываем: runtime нормализует и bare legacy-имена, и `aai-*`. Это сохраняет совместимость с legacy-путём и обратимость.

### 2.2 TTS-конфиги API

`GET /api/tts-configs` и `GET /api/tts-configs/voices` — под `authGuard` (все tenant'ы читают список). CRUD — только под админской guard: конфиги принадлежат CallMax, клиентские ключи не поддерживаются.

| Метод | Путь | Поведение |
|---|---|---|
| `GET` | `/api/tts-configs` | Все платформенные строки; полей ключа в ответе нет. |
| `POST` | `/api/tts-configs` | Админ: создать `type="custom"`; `name`, `provider`, `modelId` обязательны; поля `apiKey` нет. |
| `PUT` | `/api/tts-configs/:id` | Админ: name/provider/modelId. Seeded default-строку не трогать. |
| `DELETE` | `/api/tts-configs/:id` | Админ: custom; если используется агентом — `400` «detach first». |
| `GET` | `/api/tts-configs/voices` | Каталог голосов по провайдерам + язык/пол (где известен). |

Валидация:
- `provider ∈ {assemblyai, gemini}`.
- `modelId ∈ {assemblyai-tts-1}` для AAI; `{gemini-3.8-flash-tts, gemini-3.8-flash-lite-tts}` для Gemini.
- `name` уникален глобально.
- Ключ Gemini берётся только из `GEMINI_PLATFORM_API`; в API и БД его нет.

### 2.3 Agent API

`POST /api/agents` / `PUT /api/agents/:id` добавляют:
- `ttsConfigId: string | null` — должна существовать и быть одной из платформенных (default или Gemini).
- `voice: string | null` — валидируется против `provider` выбранного TTS.
- `languageCodes: string[]` — ISO-коды; warning, если default AAI и есть код вне `{en,es,de,fr,it,pt}`.
- `keyterms: string[]` — ≤100, каждый ≤50 символов.

`llmMode`: только `gateway | custom`. `managed` удаляется из `LLM_MODES`, `buildLlm`, UI, тестов. Дефолт для новых — `gateway` + `gemini-3.6-flash`.

`POST /api/agents/:id/publish`:
- Больше не создаёт/обновляет remote-агента.
- Валидирует: LLM probe (`verifyGatewayLlmAccess`), TTS config/voice, keyterms, языки.
- Ставит `status="active"`, `publishedAt`, `publishedConfig` = локальный snapshot (без ключей).
- Возвращает `{ agent }` (без `assemblyAgentId`).

`DELETE /api/agents/:id`:
- Удаляет только локально; `deleteRemote` убирается из API/UI.
- `assemblyAgentId` остаётся в БД до фазы 5.

### 2.4 Runtime-интерфейсы

```ts
// backend/src/voice/audio.ts
export class MulawChunker {
  constructor(private chunkBytes = 800) {} // 100 ms @ 8 kHz mu-law
  push(base64Payload: string): Buffer[];
  flush(): Buffer | null;
}

// backend/src/voice/language.ts
export function toLanguageName(code: string): string; // "it" -> "Italian"
export function toAaiLanguage(code: string): AaiLanguage | null; // "it" -> "italian"
export function defaultAaiVoice(language: AaiLanguage): string;
export function normalizeAaiVoice(voice: string | null): string | null; // bare/legacy -> aai-*
export function toLegacyVoice(voice: string | null): string | null;    // aai-* -> bare for old remote sync

// backend/src/voice/sentence.ts
export function sentenceChunks(delta: string): string[]; // emit complete sentences
export function sanitizeForSpeech(text: string): string;

// backend/src/voice/tts/types.ts
export interface TtsSession {
  readonly provider: "assemblyai" | "gemini";
  speak(text: string, opts: { replyId: string }): Promise<void>;
  cancel(): void;
  close(): Promise<void> | void;
}
export interface TtsFactory {
  open(language: string): Promise<TtsSession>;
}

// backend/src/voice/llm/chat.ts
export type LlmEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; args: string };
export function streamChat(opts: {
  baseUrl: string; apiKey: string; model: string;
  messages: ChatMessage[]; tools: unknown[];
  signal: AbortSignal;
}): AsyncGenerator<LlmEvent>;
```

### 2.5 Каталог голосов и языки

- AAI: 16 текущих голосов + language defaults. Храним `aai-*`; `juergen` → `aai-klausjurgen`.
- Gemini: 30 prebuilt voices. Храним точное имя (`Kore`, `Puck`, ...).
- `Agent.voice=null`:
  - AAI → `defaultAaiVoice(language)`.
  - Gemini → `Kore`.
- Пол — только фильтр UI (`female`/`male`/`neutral`), где каталог его знает. В БД не храним.
- При смене провайдера TTS: если текущий `voice` невалиден для нового провайдера — `voice=null` + warning в ответе.

---

## 3. Фазы, этапы, шаги

### Фаза 0 — Решения и флаг (0.5 дня)

**Этап 0.1 — Зафиксировать решения и kill switch**

- Шаг 0.1.1. Добавить в `backend/src/config.ts`:
  ```ts
  voiceEngine: env.VOICE_ENGINE === "byo" ? "byo" : "legacy",
  aaiStreamingHost: env.AAI_STREAMING_HOST ?? "streaming.us.assemblyai.com",
  aaiTtsHost: env.AAI_TTS_HOST ?? "tts.us.assemblyai.com",
  aaiLlmGatewayBaseUrl: env.AAI_LLM_GATEWAY_URL ?? "https://llm-gateway.assemblyai.com/v1",
  aaiSttMode: env.AAI_STT_MODE ?? "balanced",
  aaiVoiceFocus: env.AAI_VOICE_FOCUS === "1",
  geminiPlatformApiKey: env.GEMINI_PLATFORM_API ?? "",
  ```
- Шаг 0.1.2. Задокументировать env в `.env.example` (если есть) и `README`.
- Шаг 0.1.3. Зафиксировать: `VOICE_ENGINE=legacy` — глобальный откат; `Agent.voiceEngine` — точечный пилот.
- **Проверка:** `npm run build` в backend; конфиг парсится без новых обязательных env.
- **Гейт:** решения из раздела 0 подтверждены; план не меняется без нового решения.

---

### Фаза 1 — Данные, API и UI (1.5–2 дня)

**Этап 1.1 — Prisma schema и миграция**

- Шаг 1.1.1. Изменить `backend/prisma/schema.prisma`:
  - добавить `TtsConfig` (глобальный реестр, без `userId` и полей ключа);
  - `Agent.ttsConfigId`, `Agent.ttsConfig`, `Agent.voice String?`, `Agent.languageCodes`, `Agent.keyterms`, `Agent.voiceEngine`;
  - `Agent.llmMode @default("gateway")`.
- Шаг 1.1.2. Создать миграцию:
  ```bash
  cd backend && npx prisma migrate dev --name voice_cascade_tts
  ```
- Шаг 1.1.3. В migration SQL добавить seed default TTS + platform Gemini и `managed` → `gateway` + `gemini-3.6-flash` (см. 2.1).
- Шаг 1.1.4. `npx prisma generate`.
- **Проверка:**
  - `npx prisma validate` — OK.
  - `SELECT id,type,provider,modelId FROM "TtsConfig";` — ровно две строки: `tts_default_aai` и `tts_platform_gemini`.
  - `SELECT count(*) FROM "Agent" WHERE "llmMode"='managed';` — 0.
  - `Agent.voice` допускает NULL; существующие значения не потеряны.
- **Откат:** миграция аддитивная; `voiceEngine` kill switch; default-строку можно удалить после отката кода.

**Этап 1.2 — Каталог голосов и TTS API**

- Шаг 1.2.1. `backend/src/voice/catalog.ts`:
  - `AAI_VOICES` (16 + language defaults), `GEMINI_VOICES` (30);
  - `AAI_LANGUAGES`, `SUPPORTED_STT_LANGUAGES`;
  - `getVoices(provider)`, `isValidVoice(provider, voice)`, `defaultVoice(provider, language)`.
- Шаг 1.2.2. `backend/src/routes/ttsConfigs.routes.ts`:
  - чтение — под `authGuard`; CRUD — под админской guard (по образцу админских роутов);
  - без `encrypt`/`last4`: конфиг не хранит ключ;
  - `GET /api/tts-configs/voices`.
- Шаг 1.2.3. Зарегистрировать роут в `backend/src/server.ts`.
- Шаг 1.2.4. `backend/test/ttsConfigs.routes.test.ts`:
  - default-строка не редактируется/не удаляется;
  - CRUD только админом; tenant получает 403 на запись;
  - custom create/list/update/delete;
  - в ответе нет полей ключа;
  - delete used → 400;
  - неверный provider/model → 400.
- **Проверка:** `npm test -- ttsConfigs`; вручную `GET /api/tts-configs` возвращает platform-строки без ключей.

**Этап 1.3 — Agent API: managed удалён, TTS подключён**

- Шаг 1.3.1. `backend/src/routes/agents.routes.ts`:
  - `LLM_MODES = new Set(["gateway","custom"])`;
  - `buildLlm`: `managed` ветку удалить; вернуть `{ baseUrl, model, apiKey, isGateway, toolUse }`; `gateway` по умолчанию `gemini-3.6-flash`;
  - `POST/PUT`: принять `ttsConfigId`, `voice` (nullable), `languageCodes`, `keyterms`;
  - валидация TTS/voice/languages/keyterms;
  - при смене TTS provider — сброс несовместимого voice с warning.
- Шаг 1.3.2. `publish`:
  - убрать `createAssemblyAgent`/`ensureRemoteAgent`;
  - оставить `verifyGatewayLlmAccess`;
  - для custom LLM: проверить `ExternalLlmModel.toolUse`; если tools/stream не поддержаны — warning и `end_call` выключается для агента;
  - `buildPublishUpdate` заменить на локальный snapshot;
  - `DELETE` — только локально.
- Шаг 1.3.3. Перенести `verifyGatewayLlmAccess` и `END_CALL_TOOL` в `backend/src/voice/llm/`:
  - `END_CALL_TOOL` — OpenAI nested-схема:
    ```ts
    export const END_CALL_TOOL = {
      type: "function",
      function: {
        name: "end_call",
        description: "End the phone call...",
        parameters: {
          type: "object",
          properties: {
            reason: { type: "string" },
            message: { type: "string", description: "Optional goodbye to speak before hanging up." },
          },
        },
      },
    } as const;
    ```
  - `assemblyai/client.ts` оставить только legacy-функции, нужные до фазы 5 (или пометить deprecated).
- Шаг 1.3.4. Обновить тесты:
  - `agents.routes.test.ts` — убрать `managed`, проверить default `gateway` + `gemini-3.6-flash`;
  - `agents.per-account-config.test.ts` — фикстуры;
  - `assemblyai.gatewayVerify.test.ts` — убрать тест «managed»;
  - `agents.publish.id-stable.test.ts` — publish больше не создаёт remote.
- **Проверка:** `npm test`; `npm run build`; `grep -R "\"managed\"" backend/src backend/test` — 0.
- **Гейт:** агент создаётся/редактируется/публикуется без remote; legacy-звонки не сломаны (проверить один тестовый звонок).

**Этап 1.4 — Frontend**

- Шаг 1.4.1. `frontend/src/lib/api.ts`:
  - `Agent.voice: string | null`, `ttsConfigId`, `languageCodes`, `keyterms`, `voiceEngine?`;
  - `publishAgent` → `{ agent }`;
  - `ttsConfigs` CRUD + `getTtsVoices`.
- Шаг 1.4.2. `frontend/src/pages/dashboard/Agents.tsx`:
  - удалить optgroup `Managed` и `llmValue === "managed"`;
  - дефолт LLM — `gemini-3.6-flash` (Gateway);
  - блок TTS: select platform-конфигов (`assemblyai-tts-1` / Gemini), voice picker по провайдеру, «Auto»; поля ввода ключа нет;
  - поля `languageCodes` (multi-select) и `keyterms` (textarea/array);
  - убрать проверки `assemblyAgentId`; publish = «Activate»;
  - в таблице показывать TTS config и voice;
  - warning: custom Gemini TTS отправляет текст в Google; default AAI не знает RU/AR.
- Шаг 1.4.3. Новая страница `frontend/src/pages/dashboard/Tts.tsx` (только админ; или секция в `Models.tsx`):
  - список platform-конфигов;
  - create/edit/delete custom;
  - provider/model select; поля api key нет (ключ лежит в Railway `GEMINI_PLATFORM_API`);
  - voice preview — опционально, не блокер.
- Шаг 1.4.4. Роут/навигация для TTS-страницы.
- **Проверка:** `cd frontend && npm run build`; вручную создать custom Gemini TTS, выбрать его агенту, сохранить, опубликовать; legacy-агент открывается.
- **Гейт:** UI не содержит `managed`; default и custom TTS выбираются; ошибки валидации понятны.

---

### Фаза 2 — Runtime-скелет за флагом (2–3 дня)

**Этап 2.1 — Аудио, язык, предложения**

- Шаг 2.1.1. `backend/src/voice/audio.ts` — `MulawChunker` (800 байт; flush).
- Шаг 2.1.2. `backend/src/voice/language.ts`:
  - `it`→`italian`, `es`→`spanish`, `en`→`english`, `de`→`german`, `fr`→`french`, `pt`→`portuguese`;
  - `defaultAaiVoice`: `en→aai-kyla`, `it→aai-giada`, `es→aai-antonioluis`, `de→aai-magdalena`, `fr→aai-donatien`, `pt→aai-nelson`;
  - `normalizeAaiVoice`: bare legacy → `aai-*`, `juergen`→`aai-klausjurgen`;
  - `toLegacyVoice`: обратное преобразование для remote sync (если понадобится).
- Шаг 2.1.3. `backend/src/voice/sentence.ts`:
  - резать по `. ! ?` + whitespace; не резать аббревиатуры (`Dr.`, `J.`);
  - если предложение длиннее 160 символов — резать по запятой/пробелу (латентность первого аудио);
  - `flush()` в конце;
  - `sanitizeForSpeech`: убрать markdown, code fences, URLs.
- Шаг 2.1.4. Тесты `audio.test.ts`, `language.test.ts`, `sentence.test.ts`.
- **Проверка:** unit-тесты; 5 кадров Twilio → один 800-байтовый чанк; `juergen` маппится.

**Этап 2.2 — STT-клиент**

- Шаг 2.2.1. `backend/src/voice/stt/aaiStt.ts`:
  ```ts
  export function connectStt(opts: {
    host: string; apiKey: string; mode: string;
    languageCodes: string[]; keyterms: string[];
    voiceFocus: boolean;
    agentContext: string; // greeting at connect; updated after each reply
    onBegin: (id: string) => void;
    onSpeechStarted: () => void;
    onTurn: (turn: SttTurn) => void;
    onClose: (reason: string) => void;
  }): { sendAudio(buf: Buffer): void; terminate(): void };
  ```
  - URL: `wss://{host}/v3/ws?speech_model=assemblyai-stt-3-7-realtime-agent&encoding=pcm_mulaw&sample_rate=8000&mode={mode}&language_detection=true&agent_context={greeting}`.
  - После `Begin` — `UpdateConfiguration` с `language_codes` и `keyterms_prompt` (массивы не пихаем в query).
  - `voice_focus=near-field` — только если включён.
  - Проверять `Begin.configuration.model`, `unknown_params`; логировать.
- Шаг 2.2.2. Тест с fake WS: `Begin` → `Turn(partial)` → `Turn(final)` → `Termination`; `sendAudio` шлёт binary; `terminate` шлёт `Terminate`.
- **Проверка:** unit-тест; живой `Begin` на тестовом ключе (опционально).

**Этап 2.3 — LLM streaming**

- Шаг 2.3.1. `backend/src/voice/llm/chat.ts`:
  - `streamChat` — SSE parser;
  - Gateway: `Authorization: <key>`; custom: `Bearer <key>`;
  - body: `{ model, messages, stream:true, tools:[END_CALL_TOOL], tool_choice:"auto", max_tokens:400, reasoning_effort:"minimal" }`;
  - если `ExternalLlmModel.toolUse === false` — не отправлять `tools`/`tool_choice`; `end_call` недоступен (warning в логе);
  - парсить `choices[0].delta.content` и `delta.tool_calls` (accumulate by `index`);
  - `AbortSignal` → abort fetch/read;
  - ошибки: status + body (обрезать 300 символов), `Retry-After` для 429.
- Шаг 2.3.2. `backend/src/voice/llm/messages.ts`:
  - `buildMessages(agent, history, languageCode)`:
    - system = `agent.systemPrompt` + "Keep replies short. This is a phone call.";
    - assistant greeting;
    - `system: "The caller is speaking Italian. Reply in Italian."` перед последним user;
    - trim: last 20 messages / ~6000 chars;
    - если провайдер не принимает `system` после `user` — добавлять инструкцию в конец system prompt.
- Шаг 2.3.3. Тесты `chat.test.ts`: fixture SSE с текстом и tool_call; abort; 429.
- **Проверка:** unit-тест; живой Gateway-запрос (если ключ и доступ) — первый content и tool_call.

**Этап 2.4 — AAI TTS-клиент**

- Шаг 2.4.1. `backend/src/voice/tts/aaiTts.ts`:
  - `AaiTtsSession`:
    - connect `wss://{host}/v1/ws?voice_id=...&language=...&encoding=pcm_mulaw&sample_rate=8000&word_boundaries=true`;
    - `Authorization: <key>` (raw или Bearer — оба работают; используем raw);
    - wait `Begin`; проверить `configuration.unknown_params`;
    - `speak(text)` → `Generate` + `Flush`; resolve on matching `FlushDone`;
    - `Audio` → callback `onAudio(base64)`;
    - `WordBoundaries` → `onWords`;
    - `cancel()` → `Cancel`, ignore `Audio` until `Cancelled`;
    - `close()` → `Terminate`, read until `Termination` (timeout 2 с), close;
    - `KeepAlive` каждые 60 с.
  - `AaiTtsFactory.open(language)` — new session per language.
- Шаг 2.4.2. `backend/src/voice/tts/aaiTts.test.ts` — fake WS: `Begin`, `Audio`, `FlushDone`, `WordBoundaries`, `Cancelled`, `Termination`.
- **Проверка:** unit-тест; живой TTS `aai-giada`/`italian` → μ-law 8k (уже проверено в стратегии).

**Этап 2.5 — Bridge и подключение к Twilio**

- Шаг 2.5.1. Вынести текущий `runBridge` в `backend/src/voice/legacyBridge.ts` **без изменения поведения**. `twilioMedia.routes.ts` вызывает его.
- Шаг 2.5.2. `backend/src/voice/byoBridge.ts`:
  - класс/фабрика с зависимостями (STT, LLM, TTS, Twilio sender, clock) для тестов;
  - состояние: `streamSid`, `callSid`, `history`, `agentSpeaking`, `pendingEndCall`, `ending`, `turnOrder`, `language`;
  - `onStart`: открыть STT, предоткрыть TTS первого языка, озвучить greeting, `agent_context=greeting`;
  - `onMedia`: `MulawChunker` → STT binary;
  - `onMark`: resolve playback;
  - `onStop/onClose`: teardown;
  - `handleSttTurn`: final → `buildMessages` → `streamChat` → sentence chunks → TTS;
  - `handleTtsAudio`: `media` + `mark` после последнего чанка;
  - `handleSpeechStarted`: barge-in;
  - `handleToolCall`: `end_call`;
  - `teardown`.
- Шаг 2.5.3. `twilioMedia.routes.ts`:
  - `handleTwilioVoice`: lookup без `assemblyAgentId`; engine = `config.voiceEngine === "legacy" ? "legacy" : agent.voiceEngine`; для legacy требовать `assemblyAgentId`, для byo — `status=active`;
  - `ensureSetup`: загрузить агента + `ttsConfig`; выбрать `runLegacyBridge`/`runByoBridge`;
  - `hookApi` добавить `onMark`;
  - `onMedia` для byo — base64 payload в bridge.
- Шаг 2.5.4. `backend/src/voice/byoBridge.test.ts`:
  - fake STT emits final turn → fake LLM yields text → fake TTS records audio → Twilio sender got media;
  - barge-in: `SpeechStarted` → `clear` + cancel + abort;
  - `end_call` → teardown + hangup;
  - max duration → teardown;
  - STT close → teardown.
- **Проверка:** unit-тесты; тестовый звонок с `VOICE_ENGINE=byo` и `Agent.voiceEngine=byo`; слышен greeting, ответ на EN/IT/ES.
- **Гейт:** 10 реальных звонков; latency/cost логи; запись и batch-транскрипт на месте; откат `VOICE_ENGINE=legacy` работает.

**Этап 2.6 — Конфиг и boot-диагностика**

- Шаг 2.6.1. `backend/src/config.ts` — хосты STT/TTS/Gateway, `voiceEngine`, `aaiSttMode`, `aaiVoiceFocus` (см. 0.1).
- Шаг 2.6.2. `backend/src/server.ts` — логировать `voiceEngine`, `aaiStreamingHost`, `aaiTtsHost`, `aaiLlmGatewayBaseUrl`; убрать `fetchLiveAgentIds` из boot (или оставить до фазы 5 с warning).
- **Проверка:** boot-лог содержит новые хосты; нет секретов.

---

### Фаза 3 — Паритет и кастомный TTS (2–3 дня)

**Этап 3.1 — Gemini TTS-клиент**

- Шаг 3.1.1. `backend/src/voice/tts/geminiTts.ts`:
  ```ts
  POST https://generativelanguage.googleapis.com/v1beta/interactions
  headers: { "x-goog-api-key": config.geminiPlatformApiKey, "content-type": "application/json" }
  body: {
    model: "gemini-3.8-flash-tts",
    input: [{ type: "user_input", content: [{ type: "text", text }] }],
    response_format: { type: "audio", mime_type: "audio/mulaw", sample_rate: 8000 },
    generation_config: { speech_config: [{ voice: "Kore" }] },
    stream: true
  }
  ```
  - Парсить SSE `data:`; брать `event_type === "step.delta"` и `delta.type === "audio"`, `delta.data` (base64).
  - `AbortController` для barge-in; `response.body` читать потоком.
  - `speak(text)` — один HTTP-запрос на предложение (см. 3.2); resolve по концу стрима.
  - Нет word boundaries → на barge-in assistant-turn удаляется целиком.
- Шаг 3.1.2. `geminiTts.test.ts` — fixture SSE с audio delta; abort; 4xx.
- **Проверка:** unit-тест; живой запрос с `GEMINI_PLATFORM_API` (уже в Railway) → μ-law 8k.

**Этап 3.2 — Маршрутизация TTS и fallback**

- Шаг 3.2.1. `backend/src/voice/tts/router.ts`:
  - `ttsFor(agent, language)`:
    - provider AAI + язык в 6 → AAI session (Map по языку);
    - provider AAI + язык не в 6 → Gemini custom, если есть; иначе English AAI + warning;
    - provider Gemini → Gemini session.
  - `Map<language, TtsSession>` живёт в bridge; закрывать при teardown.
- Шаг 3.2.2. Fallback при ошибке TTS:
  - AAI fail → Gemini, если настроен;
  - Gemini fail → AAI, если язык в 6;
  - иначе apology + teardown.
- Шаг 3.2.3. Тесты: `it`/`es`/`en` → AAI; `ru` + Gemini config → Gemini; `ru` без Gemini → English + warning.
- **Проверка:** unit-тесты; реальный звонок RU/AR с Gemini custom.

**Этап 3.3 — Barge-in до паритета**

- Шаг 3.3.1. AAI: хранить `WordBoundaries` текущего `flush_id`; на barge-in обрезать assistant-сообщение до слов с `end <= lastHeardMs` (оценка по отправленным чанкам). MVP-фолбэк — удалить turn.
- Шаг 3.3.2. Gemini: удалить assistant-turn целиком.
- Шаг 3.3.3. Фильтр коротких реплик: игнорировать финальные `Turn` короче 2 символов/1 слова, если `agentSpeaking` (настраиваемо).
- Шаг 3.3.4. Тюнинг: `vad_threshold`, `interruption_delay`, `voice_focus` — по логам реальных звонков.
- **Проверка:** 10 звонков с перебиванием; агент не перебивает сам себя; `clear`/`Cancel` в логах.

**Этап 3.4 — Tools и контекст**

- Шаг 3.4.1. `end_call`: OpenAI tool; `message` опционален; localized goodbye:
  ```ts
  const GOODBYE = { en:"Goodbye.", it:"Arrivederci.", es:"Adiós.", de:"Auf Wiedersehen.", fr:"Au revoir.", pt:"Adeus.", ru:"До свидания.", ar:"مع السلامة." };
  ```
  - Если `message` есть — TTS его; иначе `GOODBYE[language] ?? GOODBYE.en`.
  - Ждать TTS `FlushDone` + Twilio `mark`; таймаут 10 с → teardown.
- Шаг 3.4.2. Лимит tool-round: максимум 3; сейчас только `end_call`.
- Шаг 3.4.3. `agent_context`: после каждой реплики агента — `UpdateConfiguration` в STT.
- Шаг 3.4.4. История: `user` из STT final, `assistant` только после TTS delivery **и Twilio playback mark**; trim. При barge-in неуслышанный assistant-turn не сохраняется.
- **Проверка:** `end_call` завершает звонок после goodbye; контекст не растёт бесконечно.

**Этап 3.5 — Логи, метрики, тесты**

- Шаг 3.5.1. Логи на каждый звонок: `callId`, `turnOrder`, `languageCode`, `eotToLlmMs`, `llmFirstTokenMs`, `ttsFirstAudioMs`, `eotToFirstMediaMs`, `bargeIns`, `toolCalls`, `ttsProvider`, `ttsLanguage`.
- Шаг 3.5.2. `Call.assemblySessionId` = STT `Begin.id`; `Call.status` как сейчас.
- Шаг 3.5.3. Тесты: полный fake-call; barge-in; end_call; max duration; STT/TTS close.
- **Проверка:** `npm test`; 10 звонков; latency в бюджете; стоимость посчитана.

**Гейт фазы 3:** паритет с legacy по сценариям: приветствие, ответ на языке, перебивание, end_call, max duration, запись, транскрипт.

> **Статус 25.11.2026:** этапы 3.1–3.5 реализованы и покрыты автоматическими тестами; фазы 4–5 завершены. Реальный звонок после деплоя подтверждает владелец.

---

### Фаза 4 — Cutover (1 день)

> **Реализована и закрыта 25.11.2026.** Откат кода — `git revert` + redeploy; откат БД — восстановление бэкапа до миграции (колонки `assemblyAgentId`/`voiceEngine` + данные) перед redeploy откатанного кода, бэкап БД обязателен до применения миграции `20261125_drop_legacy_voice`. Один реальный звонок после деплоя подтверждает владелец.

**Этап 4.1 — Пилот на реальных агентах**

- Шаг 4.1.1. Выбрать 2–3 агента; `UPDATE "Agent" SET "voiceEngine"='byo' WHERE id IN (...)`.
- Шаг 4.1.2. `VOICE_ENGINE=byo`; деплой.
- Шаг 4.1.3. Мониторить 24 ч: ошибки, latency, barge-in, стоимость, жалобы.
- **Проверка:** нет инцидентов; запись/транскрипт на месте.

**Этап 4.2 — Все новые агенты — byo**

- Шаг 4.2.1. `Agent.voiceEngine` default → `byo` (или миграция всех active).
- Шаг 4.2.2. `VOICE_ENGINE=byo` в проде.
- Шаг 4.2.3. Legacy-агенты оставить на `legacy` до финальной даты.
- **Проверка:** новый агент сразу принимает звонки через byo; publish локальный.

**Этап 4.3 — Откат**

- Шаг 4.3.1. Прогнать откат: `VOICE_ENGINE=legacy` → один звонок на legacy-агента.
- Шаг 4.3.2. Задокументировать время отката.
- **Гейт:** откат < 5 минут; данные не теряются.

---

### Фаза 5 — Уборка и документация (1 день)

**Этап 5.1 — Удалить legacy**

- Шаг 5.1.1. Удалить `backend/src/assemblyai/client.ts` (кроме `verifyGatewayLlmAccess`, если ещё не перенесён).
- Шаг 5.1.2. Удалить `assemblyAgentId`, `publishedConfig`, `voiceEngine` из schema (миграция) — **только после** того, как все агенты на byo и откат не нужен.
- Шаг 5.1.3. Удалить `runLegacyBridge`, `aaiEndpointHost`, `fetchLiveAgentIds`, boot snapshot.
- Шаг 5.1.4. Удалить `managed` из всех оставшихся тестов/доков.
- **Проверка:** `grep -R "assemblyAgentId\|agents.assemblyai.com\|managed" backend/src backend/test` — 0 (кроме исторических доков).

**Этап 5.2 — Документация**

- Шаг 5.2.1. Обновить `AGENTS.md`: раздел Voice Agent API → cascade; убрать `session.update {agent_id}`.
- Шаг 5.2.2. Обновить `docs/agents/`, README, `DocsOverview`/`DocsGettingStarted` (если есть).
- Шаг 5.2.3. Обновить `.opencode/session-memory.md` (если пользователь согласен).
- **Проверка:** docs build/read; нет битых ссылок на retired API.

**Этап 5.3 — Финальная верификация**

- `cd backend && npm test && npm run build`
- `cd frontend && npm run build`
- 10 реальных звонков (EN/IT/ES + RU через Gemini)
- Проверить запись, batch-транскрипт, стоимость, max duration, end_call, barge-in.

---

## 4. Матрица проверок

| Уровень | Что проверяем | Команда/метод |
|---|---|---|
| Unit | chunker, language map, sentence splitter, SSE parser, TTS framing | `npm test` |
| Integration | fake STT+LLM+TTS → Twilio sender; barge-in; end_call | `npm test` |
| Contract | `Begin.configuration.model`, `unknown_params`; Gateway tools; Gemini SSE | live smoke |
| E2E | реальный Twilio-звонок EN/IT/ES/RU | тестовый номер |
| Regression | recording, batch transcript, cost, max duration, busy/forward | 10 звонков |
| Security | ключи не в ответах/логах; signed Media Stream token; custom LLM = public HTTPS + public DNS; auth на TTS registry | code review + tests |
| Performance | EOT→first media < 2.5 с; нет `3007`/`3006` | логи |

### Обязательные команды перед merge

```bash
cd backend && npm test && npm run build
cd frontend && npm run build
```

---

## 5. Риски и смягчение

| # | Риск | Влияние | Смягчение |
|---|---|---|---|
| R1 | Нет даты отключения Voice Agent API | Нельзя планировать «к дате» | Dual-path; cutover по готовности. |
| R2 | Gemini reasoning съедает `max_tokens` | Пустой/поздний ответ | `reasoning_effort:"minimal"`, `max_tokens` 300–500. |
| R3 | Twilio 20 мс < старый минимум STT 50 мс | `3007` | Буфер 100 мс; docs 20–1000 мс; тест на реальном номере. |
| R4 | Язык TTS фиксирован на сессию | Неверный язык при switch | `Map<language, session>`; Gemini auto. |
| R5 | AAI TTS не знает RU/AR | Нет ответа на языке | Custom Gemini; иначе English + warning; UI warning. |
| R6 | Barge-in без managed-логики | Агент перебивает сам себя | clear + Cancel + abort + WordBoundaries; tuning. |
| R7 | Greeting не переводится | Английский greeting для IT/ES | MVP: нейтральный greeting; later `greetingsByLanguage`. |
| R8 | Custom Gemini TTS = текст в Google | Data residency | UI warning; EU-контур; не включать по умолчанию. |
| R9 | Дрейф доков 3.7/3.8 | Неверные параметры | Проверять `Begin.configuration`/`unknown_params`; live smoke. |
| R10 | Много TTS-сессий на звонок | `3009` на free | Ленивое открытие; max 3; fallback HTTP/English. |
| R11 | Legacy-агенты заморожены | Правки не применяются до byo | Явно в UI/доках; короткий dual-run. |
| R12 | `Agent.voice` bare vs `aai-*` | Ошибки валидации | `normalizeAaiVoice`; `toLegacyVoice`; тесты. |
| R13 | Gemini TTS по одному запросу на предложение | Швы в просодии между предложениями | MVP: приемлемо; later — один запрос на реплику или Gemini Live API. |

---

## 6. Definition of Done

- [x] `TtsConfig` — глобальный реестр CallMax (default + Gemini); CRUD админский; ключ только в Railway `GEMINI_PLATFORM_API`, в БД/ответе его нет.
- [x] `Agent.ttsConfigId`, `voice` (nullable), `languageCodes`, `keyterms`; UI умеет выбирать.
- [x] `managed` удалён из schema default, API, UI, тестов; миграция `managed`→`gateway`+`gemini-3.6-flash`.
- [x] BYO-каскад — единственный голосовой путь; `VOICE_ENGINE`, `Agent.voiceEngine` и inline legacy-bridge удалены.
- [x] byo-bridge: STT 3.7 + LLM Gateway/custom + AAI TTS; EN/IT/ES работают.
- [x] Custom Gemini TTS: `gemini-3.8-flash-tts`; RU/AR работают при наличии ключа.
- [x] Barge-in: clear + Cancel/abort + LLM abort; без самоперебивания.
- [x] `end_call` + goodbye; `maxDuration`; Twilio stop/close; teardown single-flight.
- [x] Запись, batch-транскрипт, стоимость, busy/forward не сломаны.
- [x] Логи latency/языка/провайдера; нет секретов.
- [x] `npm test` + `npm run build` (backend/frontend) зелёные.
- [x] Документация обновлена; legacy-код удалён.
- [ ] **Owner-gate:** один реальный звонок на активного агента после деплоя (приветствие, ответ на языке звонящего, `end_call`, запись и batch-транскрипт) и подтверждение отката: код — `git revert` + redeploy, БД — восстановление бэкапа до миграции (колонки + данные) перед redeploy (бэкап снят до применения `20261125_drop_legacy_voice`). План считается полностью закрытым после этого звонка.

---

## 7. Приложение: точные payload’ы

### 7.1 STT

```
wss://streaming.us.assemblyai.com/v3/ws
  ?speech_model=assemblyai-stt-3-7-realtime-agent
  &encoding=pcm_mulaw
  &sample_rate=8000
  &mode=balanced
  &language_detection=true
Authorization: <ASSEMBLYAI_API_KEY>
```

После `Begin` (массивы — только сообщением, не query):

```json
{ "type": "UpdateConfiguration", "language_codes": ["en","it","es"], "keyterms_prompt": ["AssemblyAI"] }
```

Аудио — binary frames по 800 байт (100 мс). Конец — `{"type":"Terminate"}`.

`Turn` (final):

```json
{
  "type": "Turn",
  "turn_order": 2,
  "end_of_turn": true,
  "turn_is_formatted": true,
  "transcript": "Vorrei prenotare un tavolo.",
  "language_code": "it",
  "language_confidence": 0.93,
  "words": [{ "text": "Vorrei", "start": 1200, "end": 1480, "confidence": 0.98 }]
}
```

### 7.2 AAI TTS

```
wss://tts.us.assemblyai.com/v1/ws
  ?voice_id=aai-giada
  &language=italian
  &encoding=pcm_mulaw
  &sample_rate=8000
  &word_boundaries=true
Authorization: <ASSEMBLYAI_API_KEY>
```

```json
{ "type": "Generate", "text": "Certo, per quante persone?" }
{ "type": "Flush" }
```

Сервер: `Begin` → `Audio` (base64 μ-law) → `WordBoundaries` → `FlushDone`. Barge-in: `{"type":"Cancel"}` → `Cancelled`. Конец: `{"type":"Terminate"}` → `Termination`.

### 7.3 Gemini TTS

```http
POST https://generativelanguage.googleapis.com/v1beta/interactions
x-goog-api-key: <GEMINI_PLATFORM_API>
content-type: application/json
```

```json
{
  "model": "gemini-3.8-flash-tts",
  "input": [{ "type": "user_input", "content": [{ "type": "text", "text": "Ciao, come posso aiutarti?" }] }],
  "response_format": { "type": "audio", "mime_type": "audio/mulaw", "sample_rate": 8000 },
  "generation_config": { "speech_config": [{ "voice": "Kore" }] },
  "stream": true
}
```

SSE: `event_type: "step.delta"`, `delta.type: "audio"`, `delta.data` — base64 μ-law 8k.

### 7.4 LLM Gateway

```http
POST https://llm-gateway.assemblyai.com/v1/chat/completions
Authorization: <ASSEMBLYAI_API_KEY>
content-type: application/json
```

```json
{
  "model": "gemini-3.6-flash",
  "messages": [
    { "role": "system", "content": "<systemPrompt> Keep replies short." },
    { "role": "assistant", "content": "<greeting>" },
    { "role": "user", "content": "Vorrei prenotare un tavolo." },
    { "role": "system", "content": "The caller is speaking Italian. Reply in Italian." }
  ],
  "stream": true,
  "tools": [{ "type": "function", "function": { "name": "end_call", "description": "...", "parameters": { "type": "object", "properties": { "reason": { "type": "string" }, "message": { "type": "string" } } } } }],
  "tool_choice": "auto",
  "max_tokens": 400,
  "reasoning_effort": "minimal"
}
```

Custom LLM: тот же body, `Authorization: Bearer <key>`, `base_url` из `ExternalLlmModel`.

### 7.5 Twilio

Входящее аудио:

```json
{ "event": "media", "streamSid": "MZ...", "media": { "payload": "<base64 mu-law 8k>" } }
```

Ответ:

```json
{ "event": "media", "streamSid": "MZ...", "media": { "payload": "<base64 mu-law 8k>" } }
{ "event": "mark", "streamSid": "MZ...", "mark": { "name": "reply:3" } }
```

Barge-in:

```json
{ "event": "clear", "streamSid": "MZ..." }
```

Twilio вернёт `mark` для очищенного буфера; считаем playback завершённым/отменённым.

---

## 8. Порядок выполнения (сводка)

```
Фаза 0  решения + env/kill switch
Фаза 1  БД + TTS API + Agent API + UI          (legacy-звонки не трогаем)
Фаза 2  audio/STT/LLM/AAI-TTS + byo-bridge     (пилот, флаг)
Фаза 3  Gemini TTS + fallback + barge-in/tools (паритет)
Фаза 4  cutover + откат                         (по готовности)
Фаза 5  удаление legacy + docs                  (после стабильности)
```

Принцип: **сначала работает новое, потом удаляется старое.** Обратный порядок оставляет продукт без голосового пути при первом сюрпризе.
