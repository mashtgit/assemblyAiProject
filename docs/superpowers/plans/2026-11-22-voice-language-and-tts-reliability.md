# Voice language & TTS reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Статус (25.11.2026):** все задачи плана реализованы; фазы 4–5 плана 18.11 закрыты и задеплоены (`d6f3e59`). Реальный звонок после деплоя выполнен (`cmwvw6kep0001n62bimnebirx`, 25.11): language-gating подтверждён (`it 0.415`/`de 0.320` отклонены, `es 0.838`/`de 0.951` приняты), `end_call`, запись и задержки в норме. **Остаются открытыми только два owner-gate:** Task 5 Step 5 — живой Gemini TTS ключ/тир (все прогоны шли через AAI TTS-1), и Task 8 Step 2 — точная последовательность EN → RU → EN → IT. Новый дефект звонка 25.11 (RU «до свидания» определено как `de 0.963` + мусор после прощания) вынесен в отдельный follow-up и не дублирует задачи этого плана. Откат: code = revert+redeploy, DB = восстановление из бэкапа.

**Goal:** Исправить реальные причины сбоев звонков: ложное определение языка, галиматицу TTS и мгновенное завершение звонка при ошибке Gemini TTS; добавить надёжную историю звонка и fallback-модели LLM в конфигуратор.

**Architecture:** Язык каждой STT-финальной реплики доставляется в LLM как факт, но проходит confidence-gating в чистой функции. TTS-ошибка больше не убивает звонок: провайдер исключается из кандидатов, включается кросс-провайдерный fallback, причина пишется в текст лога. Publish проверяет LLM и TTS заранее. Fallback-модели Gateway хранятся в `Agent.fallbackModelIds` и передаются в `fallbacks` запроса.

**Tech Stack:** Node/TypeScript + Fastify + Prisma, Vitest, AssemblyAI Streaming v3, AssemblyAI LLM Gateway, Gemini Interactions API, Twilio Media Streams.

**Spec:** `docs/superpowers/specs/2026-11-22-voice-language-and-tts-reliability-design.md`

## Global Constraints

- `MIN_LANGUAGE_CONFIDENCE = 0.6` — код языка принимается только при `confidence >= 0.6`.
- История LLM: `MAX_HISTORY_MESSAGES = 30`, `MAX_HISTORY_CHARS = 8000`.
- STT: `assemblyai-stt-3-7-realtime-agent`, `pcm_mulaw`, `8000`, чанк 100 мс; `language_codes` ≤ 10; `prompt` ≤ 1750 chars; `keyterms_prompt` ≤ 100 / 50 chars.
- `agent_context` ≤ 1750 chars.
- Gateway `fallbacks`: ≤ 2 модели (`fallback_config.depth` ≤ 2), каждая из whitelist `GATEWAY_LLM_MODELS`, не равна primary. Circuit breaker включается только при наличии ≥1 fallback.
- Auth: AssemblyAI — сырой ключ без `Bearer`; Gemini — заголовок `x-goog-api-key`.
- Поля STT подтверждены живыми доками: `Turn.language_confidence`, `prompt` обновляется через `UpdateConfiguration`.
- Fallback-модели и circuit breaker применяются **только** при `llmMode === "gateway"`; для custom-провайдера UI-поле скрыто и `fallbacks` не шлётся.
- Latency: код не трогаем, замер идёт по уже логируемому `eotToFirstMediaMs`.
- Никаких новых зависимостей; Node `fetch` уже пулит соединения.
- Коммиты только с явного запроса пользователя — **в tasks шаг Commit пропустить, если пользователь не просил коммитить**.

## Review Focus

| Вход / условие | Ожидаемое поведение | Тест в задаче |
|---|---|---|
| Короткая реплика («Hello», `language_confidence: 0.2`) | Язык ответа не меняется, в логе есть отказ | Task 4 |
| Неизвестный/новый код STT (`sk`, `fa`) | `languageName()` даёт верное имя, LLM получает его | Task 2 |
| Gemini TTS возвращает 401 при приветствии | Звонок не завершается, причина видна в сообщении лога | Task 5 |
| Язык вне six AAI TTS и Gemini недоступен | Явный warning, а не тихий English voice, читающий русский текст | Task 5 |
| Основная модель Gateway отказывает | Запрос уходит на fallback, агент не немотствует | Task 7 |

---

### Task 1: STT — confidence и контекстный prompt

**Files:**
- Modify: `backend/src/voice/stt/aaiStt.ts`
- Test: `backend/test/voice.stt.test.ts`

**Interfaces:**
- Consumes: WebSocket `Turn` message (`language_code`, `language_confidence`).
- Produces: `SttTurn.languageConfidence: number | null`; `SttOpts.prompt?: string`; `SttSession.update(opts)` расширяется полем `prompt?: string`.

- [ ] **Step 1: Написать падающие тесты**

```ts
it("forwards language_confidence from the Turn message", ...);      // 0.87 -> 0.87
it("adds prompt to the connection query when provided", ...);       // URL содержит prompt=
it("omits prompt from the query when empty", ...);
it("sends prompt in UpdateConfiguration", ...);
```

- [ ] **Step 2: Запустить тесты, убедиться что падают**

Run: `cd backend && npx vitest run test/voice.stt.test.ts`
Expected: FAIL (свойство `languageConfidence` undefined, `prompt` не в URL).

- [ ] **Step 3: Реализовать в `backend/src/voice/stt/aaiStt.ts`**

Добавить поле в `SttTurn`, парсинг `msg.language_confidence`, опцию `prompt` в `SttOpts`, query-параметр `prompt` только при непустом значении, поле `prompt` в `UpdateConfiguration`. Остальные параметры не трогать.

- [ ] **Step 4: Запустить тесты, убедиться что проходят**

Run: `cd backend && npx vitest run test/voice.stt.test.ts`
Expected: PASS.

---

### Task 2: Карта языков и gating-функция

**Files:**
- Modify: `backend/src/voice/language.ts`
- Test: `backend/test/voice.language.test.ts`

**Interfaces:**
- Produces: `MIN_LANGUAGE_CONFIDENCE = 0.6`; `chooseLanguage(previous: string, detected: string | null, confidence: number | null, defaultCode: string): { code: string; accepted: boolean }`; расширенный `LANGUAGE_NAMES`.

- [ ] **Step 1: Написать падающие тесты**

```ts
expect(chooseLanguage("en", "ru", 0.87, "en")).toEqual({ code: "ru", accepted: true });
expect(chooseLanguage("en", "ru", 0.3, "en")).toEqual({ code: "en", accepted: false });
expect(chooseLanguage("it", null, 0.9, "en")).toEqual({ code: "it", accepted: false });
expect(chooseLanguage("en", "sk", 0.8, "en")).toEqual({ code: "sk", accepted: true });
expect(languageName("sk")).toBe("Slovak");
expect(languageName("fa")).toBe("Persian");
expect(languageName("zz")).toBe("English");
```

- [ ] **Step 2: Запустить тесты, убедиться что падают**

Run: `cd backend && npx vitest run test/voice.language.test.ts`
Expected: FAIL (`chooseLanguage` not exported, `languageName("sk")` === "English").

- [ ] **Step 3: Реализовать в `backend/src/voice/language.ts`**

Чистая функция: принять `detected`, если не null и `confidence >= 0.6`; иначе вернуть `previous`. Дополнить `LANGUAGE_NAMES` всеми 32 кодами из документации STT плюс `cs`, `sk`, `sr`, `uk`, `he`, `fa`, `ro`, `sv`, `vi`, `ur`, `el`, `hu`, `th`, `id`.

- [ ] **Step 4: Запустить тесты, убедиться что проходят**

Run: `cd backend && npx vitest run test/voice.language.test.ts`
Expected: PASS.

---

### Task 3: Сообщения LLM — одна языковая инструкция и полная история

**Files:**
- Modify: `backend/src/voice/llm/messages.ts`
- Test: `backend/test/voice.messages.test.ts`

**Interfaces:**
- Consumes: `ChatMessage[]`, `languageCode: string`, `languageName()`.
- Produces: `buildMessages(systemPrompt, history, languageCode)` — та же сигнатура; константы `MAX_HISTORY_MESSAGES = 30`, `MAX_HISTORY_CHARS = 8000`.

- [ ] **Step 1: Написать падающие тесты**

```ts
it("keeps all 25 turns within the new cap", ...);
it("drops oldest content first when over 8000 chars", ...);
it("injects exactly one Reply-in instruction", ...); // system.match(/Reply in Russian\./g).length === 1
```

- [ ] **Step 2: Запустить тесты, убедиться что падают**

Run: `cd backend && npx vitest run test/voice.messages.test.ts`
Expected: FAIL (сохраняется 20 сообщений, лимит 6000).

- [ ] **Step 3: Реализовать в `backend/src/voice/llm/messages.ts`**

Поднять константы, оставить порядок сообщений и обрезку с конца; инструкцию оставить в одном системном сообщении.

- [ ] **Step 4: Запустить тесты, убедиться что проходят**

Run: `cd backend && npx vitest run test/voice.messages.test.ts`
Expected: PASS.

---

### Task 4: byoBridge — gating языка и логирование решения

**Files:**
- Modify: `backend/src/voice/byoBridge.ts`
- Test: `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- Consumes: `chooseLanguage`, `SttTurn.languageConfidence`, `buildMessages`.
- Produces: `onTurn` использует `chooseLanguage(currentLanguage, turn.languageCode, turn.languageConfidence, greetingLanguage(agent.languageCodes))`; лог `byo language decision` с полями `turnOrder`, `detectedLanguage`, `languageConfidence`, `accepted`, `language`. При прерванном ответе в `history` добавляется короткий assistant-маркер `(answer interrupted)` — в TTS он не попадает.

- [ ] **Step 1: Написать падающие тесты**

```ts
it("switches reply language when confidence is high", ...);      // ru/0.87 -> system содержит "Reply in Russian."
it("keeps previous language when confidence is low", ...);       // затем it/0.2 -> остаётся Russian
it("logs the rejected language decision", ...);                  // log.info вызван с 'byo language decision', accepted:false
it("adds an assistant marker after an interrupted reply", ...); // history не содержит двух user подряд
```

- [ ] **Step 2: Запустить тесты, убедиться что падают**

Run: `cd backend && npx vitest run test/voice.byoBridge.test.ts`
Expected: FAIL (второй ответ уходит на Italian, лога нет).

- [ ] **Step 3: Реализовать в `backend/src/voice/byoBridge.ts`**

В `onTurn` заменить прямое присваивание `currentLanguage` на вызов `chooseLanguage`, залогировать решение и передать принятый язык в `reply`. В `reply` передавать язык в `buildMessages` как сейчас.

- [ ] **Step 4: Запустить тесты, убедиться что проходят**

Run: `cd backend && npx vitest run test/voice.byoBridge.test.ts`
Expected: PASS.

---

### Task 5: TTS — ошибка не завершает звонок, причина видна

**Files:**
- Modify: `backend/src/voice/tts/geminiTts.ts`, `backend/src/voice/byoBridge.ts`
- Test: `backend/test/voice.geminiTts.test.ts`, `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- Produces: `GeminiTtsError extends Error` с полями `status: number`, `body: string`; `message` содержит `status` и первые 200 символов `body`. `handleTtsError` больше не вызывает `teardown`, а помечает провайдера в `failedProviders`; `ttsCandidates` получает параметр `excludedProviders` и фильтрует кандидатов. Текущая реплика после ошибки не пересинтезируется — восстановление на следующем `ttsFor`.

- [ ] **Step 1: Написать падающие тесты**

```ts
it("surfaces HTTP status and body in the error message", ...);   // fetch 401 + body -> /401.*unauthorized/
it("does not end the call when Gemini TTS open/speak fails", ...); // onEnd не вызван с tts-error
it("falls back to the next provider for the same reply", ...);   // второй openTts использован
```

- [ ] **Step 2: Запустить тесты, убедиться что падают**

Run: `cd backend && npx vitest run test/voice.geminiTts.test.ts test/voice.byoBridge.test.ts`
Expected: FAIL (`onEnd("tts-error")`, сообщение без status).

- [ ] **Step 3: Реализовать**

В `geminiTts.ts`: при `!res.ok` бросать `GeminiTtsError`, сообщение включает `status` и тело. В `byoBridge.ts`: `handleTtsError` добавляет провайдера в `failedProviders`, пишет `log.error({callId, err}, \`TTS runtime error: ${String(err)}\`)`, закрывает кеш сессий этого провайдера, **не вызывает `teardown`**; `ttsFor` передаёт `failedProviders` в `ttsCandidates`, а при пустом списке кандидатов использует AAI `en` с warning.

- [ ] **Step 4: Запустить тесты, убедиться что проходят**

Run: `cd backend && npx vitest run test/voice.geminiTts.test.ts test/voice.byoBridge.test.ts`
Expected: PASS.

- [ ] **Step 5: Проверить вручную на реальном звонке**

Позвонить на номер Анны с Gemini TTS; ожидаемо: нет `completed/duration 0`, в логах Railway видна строка `TTS runtime error: Gemini TTS 401: ...`.

---

### Task 6: Publish-пробы LLM и TTS

**Files:**
- Create: `backend/src/voice/tts/verify.ts`
- Modify: `backend/src/routes/agents.routes.ts` (publish handler, строка ~505)
- Test: `backend/test/voice.ttsVerify.test.ts`

**Interfaces:**
- Produces: `verifyTtsAccess(opts: { provider: "assemblyai" | "gemini"; modelId: string; voice: string; language: string; apiKey: string; aaiHost: string; fetchImpl?: typeof fetch; WebSocketImpl?: typeof WebSocket }): Promise<void>`. Gemini — реальный тестовый interaction; AAI — WS с ожиданием `Begin`/`Error`, а не просто апгрейд. Заодно `verifyGatewayLlmAccess` проверяет **все** переданные модели (сейчас опрашивает только `llm[0]`): primary + fallback.

- [ ] **Step 1: Написать падающие тесты**

```ts
it("throws an actionable error on Gemini 401", ...);  // содержит modelId и '401'
it("throws when AAI TTS rejects before Begin", ...);
```

- [ ] **Step 2: Запустить тесты, убедиться что падают**

Run: `cd backend && npx vitest run test/voice.ttsVerify.test.ts`
Expected: FAIL (модуль не найден).

- [ ] **Step 3: Реализовать и подключить к publish**

`verifyTtsAccess` — тестовый interaction для Gemini и открытие WS для AAI. В `POST /api/agents/:id/publish` сразу после `verifyGatewayLlmAccess(...)` вызвать проверку для `ttsConfig` агента; при ошибке вернуть 400 с текстом ошибки, как это уже делает LLM-проба.

- [ ] **Step 4: Запустить тесты, убедиться что проходят**

Run: `cd backend && npx vitest run test/voice.ttsVerify.test.ts test/agents.routes.test.ts`
Expected: PASS.

---

### Task 7: Fallback-модели Gateway в конфигураторе

**Files:**
- Modify: `backend/prisma/schema.prisma` (поля `Agent.fallbackModelIds String[] @default([])` и `Agent.circuitBreaker Boolean @default(false)`)
- Create: `backend/prisma/migrations/20261122_add_agent_fallback_models/migration.sql`
- Modify: `backend/src/routes/agents.routes.ts`, `backend/src/voice/llm/chat.ts`, `backend/src/voice/llm/verify.ts`, `frontend/src/pages/dashboard/Agents.tsx`
- Test: `backend/test/agents.routes.test.ts`, `backend/test/voice.chat.test.ts`

**Interfaces:**
- Consumes: `LlmEntry`, `GATEWAY_LLM_MODELS`, `isAllowedGatewayModelId`.
- Produces: `StreamOpts.fallbacks?: string[]`; `StreamOpts.circuitBreaker?: boolean`; `ResolvedLlm.fallbackModelIds: string[]`; `Agent.fallbackModelIds`; `Agent.circuitBreaker`. `fallbacks` передаются только при непустом списке и только для Gateway.

- [ ] **Step 1: Написать падающие тесты**

```ts
it("rejects a fallback outside the gateway whitelist", ...);   // 400
it("rejects a fallback equal to the primary model", ...);      // 400
it("sends fallbacks array in the chat request", ...);          // body.fallbacks[0].model
it("sends circuit_breaker_config only with a fallback", ...);
```

- [ ] **Step 2: Запустить тесты, убедиться что падают**

Run: `cd backend && npx vitest run test/agents.routes.test.ts test/voice.chat.test.ts`
Expected: FAIL.

- [ ] **Step 3: Реализовать backend**

Миграция + валидация в create/update агента (≤2, whitelist, != primary, только `llmMode === "gateway"`). `buildLlm`/`runByoCascade` передают `fallbackModelIds` в `StreamOpts`; `streamChat` добавляет `fallbacks` только при непустом списке и, при включённом `circuitBreaker`, `fallback_config.circuit_breaker_config` (`percent_threshold: 200`, `failure_threshold: 20`). Publish проверяет все модели (primary + fallbacks) через `verifyGatewayLlmAccess`.

- [ ] **Step 4: Реализовать UI**

В `frontend/src/pages/dashboard/Agents.tsx` рядом с выбором основной Gateway-модели добавить multi-select fallback-моделей из `/api/llm-gateway-models` и чекбокс circuit breaker (неактивный без выбранного fallback). Оба поля показывать только для `llmMode === "gateway"`.

- [ ] **Step 5: Запустить тесты и сборки**

Run: `cd backend && npx vitest run && cd ../frontend && npx tsc --noEmit && npm run build`
Expected: PASS.

---

### Task 8: Документация и E2E-гейт

**Files:**
- Modify: `docs/voice-runtime.md`, `.opencode/session-memory.md`
- Test: нет (ручной прогон).

- [ ] **Step 1: Обновить `docs/voice-runtime.md`**

Описать: confidence-gating языка, единую языковую инструкцию, поведение при TTS-ошибке, publish-пробы, fallback-модели. Явно зафиксировать, что Real-time translation не используется для управления репликами.

- [ ] **Step 2: Прогнать реальные звонки (владелец)**

EN → RU → EN → IT на одном номере; проверить: язык ответа совпадает с репликой, контекст предыдущих фраз сохраняется, при отключённом Gemini звонок не становится `duration 0`, в логах видна причина.

- [ ] **Step 3: Записать ключевые решения в `.opencode/session-memory.md`**

---

## Self-Review

- [x] G1 — Task 1 (confidence), Task 2 (gating + map), Task 4 (integration), Review Focus #1/#2.
- [x] G2 — Task 3 (история 30/8000), Task 4 (язык передаётся в LLM).
- [x] G3 — Task 5 (нет teardown, причина в логе), Task 6 (publish-проба), Review Focus #3/#4.
- [x] G4 — Task 7 (fallbacks в конфигураторе и запросе), Review Focus #5.
- [x] G5 — Task 6 (LLM уже проверялся, добавлена TTS-проба и проверка fallback-моделей).
- [x] Non-goal real-time translation зафиксирован в Task 8.
- [x] Keep-alive: изменений нет, зафиксировано в Global Constraints.
