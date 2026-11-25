# Voice cutover and legacy removal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Статус (25.11.2026):** все 6 задач выполнены, задеплоены коммитом `d6f3e59` (Railway deploy `cd09a429` SUCCESS, миграция `20261125_drop_legacy_voice` применена в 08:24 UTC), реальный звонок владельца выполнен. План закрыт. Новые дефекты, найденные звонком, выносятся в отдельный follow-up, а не в этот план.

**Goal:** Сделать BYO-каскад единственным голосовым путём, удалить legacy Voice Agent API и полностью закрыть план `2026-11-18-voice-cascade-and-tts-config.md` (фазы 4 и 5).

**Architecture:** Убирается двойная маршрутизация (`VOICE_ENGINE` + `Agent.voiceEngine` + inline legacy-мост). Активный агент всегда обслуживается локальным каскадом STT 3.7 → LLM Gateway/custom → AAI/Gemini TTS → Twilio. Удаляются legacy-клиент, boot-inventory, remote delete/publish guards, колонки `assemblyAgentId` и `voiceEngine`. `publishedConfig` остаётся как локальный JSON-снапшот Publish.

**Tech Stack:** Node/TypeScript, Fastify, Prisma/PostgreSQL, Vitest, Twilio Media Streams, AssemblyAI STT/TTS/LLM Gateway, Gemini TTS.

**Spec:** `docs/superpowers/plans/2026-11-18-voice-cascade-and-tts-config.md` (фазы 4–5) и `docs/voice-runtime.md` (текущее поведение). Согласованный owners-объём: полное удаление legacy, `publishedConfig`/`publishedAt` сохраняются, `scripts/*aai*` удаляются, откат = `git revert` + redeploy.

## Global Constraints

- Никаких новых зависимостей.
- Коммиты только по явному запросу владельца — шаги Commit в этом плане пропускаются.
- `publishedConfig` и `publishedAt` **остаются**; из snapshot удаляется только ключ `voiceEngine`.
- `Call.assemblySessionId` **остаётся** — BYO пишет туда STT `Begin.id`.
- `END_CALL_TOOL` в `backend/src/voice/llm/tools.ts` **остаётся** — его использует BYO; удаляется только дубликат в `assemblyai/client.ts`.
- Исторические миграции не переписываются; изменения схемы — только новой миграцией.
- `VOICE_ENGINE` / `AAI_ENDPOINT_HOST` больше не поддерживаются ни в коде, ни в env, ни в доках. Откат = revert коммита + redeploy предыдущего образа.
- `npm start` выполняет `prisma migrate deploy`, поэтому миграция и код уходят одним деплоем.
- Верификация после каждого task: `cd backend && npx vitest run && npm run build`; после Task 5 дополнительно `cd frontend && npx tsc --noEmit && npm run build`.

## Review Focus

| Вход / условие | Ожидаемое поведение | Тест |
|---|---|---|
| Активный агент без `assemblyAgentId` после дропa колонки | Звонок маршрутизируется в BYO, `<Connect><Stream>` без «Agent not configured» | Task 2, `twilio.byo-routing.test.ts` |
| Publish агента после удаления legacy-ветки | Проходит проверки LLM/TTS и ставит `status="active"` | Task 2/3, `agents.routes.test.ts` |
| `DELETE /api/agents/:id` без `deleteRemote` | Локальное удаление, никакого remote-вызова и `207` | Task 3, `agents.routes.test.ts` |
| Boot без `VOICE_ENGINE`/`AAI_ENDPOINT_HOST` в env | `loadConfig()` не требует их и не содержит полей `voiceEngine`/`aaiEndpointHost` | Task 1, `voice.cutover.test.ts` |
| UI активного агента после дропa `voiceEngine` | JSON-снапшот доступен, бейдж «Legacy (frozen)» и warning исчезли | Task 5, `api.test.ts` + `tsc --noEmit` |

---

### Task 1: Конфиг и boot без переключателя движка

**Files:**
- Modify: `backend/src/config.ts:1-28,40-68`
- Modify: `backend/src/server.ts:17-31,70-98`
- Delete: `backend/src/voice/engine.ts`, `backend/test/voice.engine.test.ts`
- Test: `backend/test/voice.cutover.test.ts` (create)

**Interfaces:**
- Consumes: `loadConfig(env)` — текущая сигнатура без изменений.
- Produces: `Config` без полей `voiceEngine` и `aaiEndpointHost`; `backend/src/voice/engine.ts` и `agentVoiceEngine` больше не существуют.

- [x] **Step 1: Написать падающий тест**

`backend/test/voice.cutover.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const minimalEnv = {
  DATABASE_URL: "postgresql://x", SESSION_SECRET: "s", FRONTEND_URL: "https://app",
  GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "s", GOOGLE_REDIRECT_URI: "https://cb",
  PUBLIC_BASE_URL: "https://api",
};

describe("BYO-only config", () => {
  it("loads without VOICE_ENGINE or AAI_ENDPOINT_HOST", () => {
    const cfg = loadConfig(minimalEnv);
    expect(cfg).not.toHaveProperty("voiceEngine");
    expect(cfg).not.toHaveProperty("aaiEndpointHost");
    expect(cfg.assemblyAiApiKey).toBe("");
  });
});
```

- [x] **Step 2: Запустить тест, убедиться что падает**

Run: `cd backend && npx vitest run test/voice.cutover.test.ts`
Expected: FAIL — `expected { voiceEngine: 'legacy', aaiEndpointHost: ... } to not have property 'voiceEngine'`.

- [x] **Step 3: Реализовать**

Удалить из `Config` и `loadConfig()` поля `voiceEngine` и `aaiEndpointHost`; из boot-лога в `server.ts` удалить `aaiHost` и `voiceEngine`; удалить блок `if (config.voiceEngine === "legacy") { fetchLiveAgentIds... }` и комментарий «dynamic import like the boot snapshot below» (оставить сам dynamic import для SIGTERM/SIGINT). Удалить файлы `voice/engine.ts` и `test/voice.engine.test.ts`.

- [x] **Step 4: Запустить тест, убедиться что проходит**

Run: `cd backend && npx vitest run test/voice.cutover.test.ts`
Expected: PASS.

---

### Task 2: Маршрутизация всегда BYO

**Files:**
- Modify: `backend/src/routes/twilioMedia.routes.ts:13,161-191,764-778`
- Modify: `backend/src/routes/agents.routes.ts:17,527-548`
- Test: `backend/test/twilio.byo-routing.test.ts:25-104`

**Interfaces:**
- Consumes: `buildMediaStreamTwiml`, `hookApi`, `runByoCascade` — без изменений.
- Produces: маршрутизация без `VOICE_ENGINE` и `agentVoiceEngine`; `voice/engine.ts` удалён в Task 1.

- [x] **Step 1: Обновить тесты под новый контракт**

В `twilio.byo-routing.test.ts`: удалить `voiceEngine: "byo"` из `baseConfig`; в первом тесте заменить ожидание `OR: [...]` на `where` без `OR`/`assemblyAgentId` (`expect.not.objectContaining` для обоих); удалить тест «keeps the global legacy rollback strict» (строки 90–104). В `agents.routes.test.ts` удалить тесты `409 voice_runtime_unavailable` и `409 legacy_publish_disabled` для legacy-агентов.

- [x] **Step 2: Запустить тесты, убедиться что падают**

Run: `cd backend && npx vitest run test/twilio.byo-routing.test.ts test/agents.routes.test.ts`
Expected: FAIL — в `where` всё ещё есть `OR`/`assemblyAgentId`, publish всё ещё возвращает 409.

- [x] **Step 3: Реализовать**

В `twilioMedia.routes.ts`: удалить import `agentVoiceEngine`; заменить `routable` на пустой объект (запросы уже фильтруют `status: "active"`); в `hit` и в логе убрать `assemblyId` и `engine`; заменить guard на `if (!agent)`; в `runBridge()` удалить `const engine = ...` и legacy-условие — всегда вызывать `runByoCascade(agent as AgentWithVoice)`. Оставить существующие проверки BYO-ключей внутри каскада.

В `agents.routes.ts`: удалить import `agentVoiceEngine`, ветки `engine === "legacy"` (строки 530–542); превратить `engine === "byo" && !config.assemblyAiApiKey` → `!config.assemblyAiApiKey`, `engine === "byo" && provider === "gemini" && !config.geminiPlatformApiKey` → `provider === "gemini" && !config.geminiPlatformApiKey`.

- [x] **Step 4: Запустить тесты, убедиться что проходят**

Run: `cd backend && npx vitest run test/twilio.byo-routing.test.ts test/agents.routes.test.ts`
Expected: PASS.

---

### Task 3: Удалить legacy-клиент и inline-мост

**Files:**
- Delete: `backend/src/assemblyai/client.ts`, `backend/test/assemblyai.create.test.ts`, `backend/test/assemblyai.update.test.ts`, `backend/test/assemblyai.ensure.test.ts`
- Modify: `backend/src/routes/twilioMedia.routes.ts:15,779-1020`
- Modify: `backend/src/routes/agents.routes.ts:5,481-495`
- Modify: `backend/test/assemblyai.gatewayVerify.test.ts:2,74-96`
- Test: `backend/test/agents.routes.test.ts:68-94`

**Interfaces:**
- Consumes: `verifyGatewayLlmAccess` из `backend/src/voice/llm/verify.ts`.
- Produces: `backend/src/assemblyai/` содержит только `gatewayModels.ts`.

- [x] **Step 1: Подготовить тесты**

В `assemblyai.gatewayVerify.test.ts`: заменить импорт `verifyGatewayLlmAccess` на `../src/voice/llm/verify.js`, удалить legacy-кейсы (строки 74–96). Удалить три файла тестов legacy CRUD. В `agents.routes.test.ts` удалить кейсы `deleteRemote` и ожидание `207`/remoteWarning; оставить кейс обычного локального удаления.

- [x] **Step 2: Зафиксировать базовый прогон**

Run: `cd backend && npx vitest run test/assemblyai.gatewayVerify.test.ts test/agents.routes.test.ts && npm run build`
Expected: PASS. Это чистый baseline перед удалением: красная фаза для удаляемых символов возникает на Task 4 как ошибки компилятора/тестов, если импорты не вычищены.

- [x] **Step 3: Реализовать**

В `twilioMedia.routes.ts` удалить весь legacy-блок `runBridge()` от `if (!config.assemblyAiApiKey) ...` до конца функции (строки 779–1020), оставив только `await runByoCascade(...)`; удалить import `WebSocket` из `ws`, если после этого он не используется. В `agents.routes.ts` удалить import `deleteAssemblyAgent` и ветку `deleteRemote` в DELETE-хендлере — всегда локальный `prisma.agent.delete`, ответ `{ ok: true }`. Удалить `backend/src/assemblyai/client.ts` целиком (реализация `verifyGatewayLlmAccess` уже lives в `voice/llm/verify.ts`).

- [x] **Step 4: Запустить тесты, убедиться что проходят**

Run: `cd backend && npx vitest run test/assemblyai.gatewayVerify.test.ts test/agents.routes.test.ts test/twilio.media-auth.test.ts`
Expected: PASS.

---

### Task 4: Схема и миграция — дроп legacy-колонок

**Files:**
- Modify: `backend/prisma/schema.prisma:151,162-163`
- Create: `backend/prisma/migrations/20261125_drop_legacy_voice/migration.sql`
- Modify: фикстуры `backend/test/agents.routes.test.ts`, `backend/test/agents.per-account-config.test.ts`, `backend/test/twilio.byo-routing.test.ts`

**Interfaces:**
- Consumes: текущая схема Prisma.
- Produces: `Agent` без `voiceEngine` и `assemblyAgentId`; `publishedConfig` остаётся.

- [x] **Step 1: Написать миграцию**

`backend/prisma/migrations/20261125_drop_legacy_voice/migration.sql`:

```sql
-- Drop legacy AssemblyAI Voice Agent deployment link and per-agent engine switch.
DROP INDEX IF EXISTS "Agent_assemblyAgentId_key";
ALTER TABLE "Agent" DROP COLUMN IF EXISTS "assemblyAgentId", DROP COLUMN IF EXISTS "voiceEngine";
```

В `schema.prisma` удалить строки `voiceEngine` и `assemblyAgentId` и убрать у `@unique` у `assemblyAgentId`; уточнить комментарий `publishedConfig` → `// key-free snapshot of last publish`.

- [x] **Step 2: Проверить схему и сгенерировать клиент**

Run: `cd backend && npx prisma validate && npx prisma generate`
Expected: VALIDATE OK, generated client без `voiceEngine`/`assemblyAgentId`.

- [x] **Step 3: Обновить фикстуры и снапшот**

Убрать `voiceEngine`/`assemblyAgentId` из фикстур тестов; из `snapshot` в `agents.routes.ts` удалить ключ `voiceEngine` (строка 612) и соответствующее ожидание в `agents.routes.test.ts`. `publishedConfig` и `publishedAt` сохранить.

- [x] **Step 4: Запустить полный backend-набор и сборку**

Run: `cd backend && npx vitest run && npm run build`
Expected: PASS, без ошибок типов о несуществующих полях.

---

### Task 5: Frontend без legacy-полей

**Files:**
- Modify: `frontend/src/lib/api.ts:91,104-105,165,181`
- Modify: `frontend/src/pages/dashboard/Agents.tsx:287,362,686-690`
- Test: `frontend/src/lib/api.test.ts`

**Interfaces:**
- Consumes: `api.deleteAgent(id)` из UI.
- Produces: `deleteAgent(id: string)` — один аргумент, URL без query-параметров.

- [x] **Step 1: Написать падающий тест**

В `frontend/src/lib/api.test.ts`:

```ts
it("deletes an agent locally without a remote-delete query flag", async () => {
  globalThis.fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ ok: true }), { status: 200 }),
  ) as unknown as typeof fetch;
  await expect(api.deleteAgent("a1")).resolves.toEqual({ ok: true });
  const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/agents/a1");
  expect(init.method).toBe("DELETE");
});
```

- [x] **Step 2: Запустить тест, убедиться что падает**

Run: `cd frontend && npx vitest run src/lib/api.test.ts`
Expected: FAIL — вызов в UI всё ещё добавляет `?deleteRemote=true`, поэтому URL не равен `/api/agents/a1`.

- [x] **Step 3: Реализовать**

В `api.ts`: `deleteAgent: (id: string) => request(... \`/api/agents/${id}\` ...)`; удалить `voiceEngine?: string` и `assemblyAgentId` из типа `Agent`. В `Agents.tsx`: убрать `voiceEngine` из draft JSON, бейдж «Legacy (frozen)» (оставить просто статус), warning-блок 686–690; оставить JSON-кнопку и текст про `publishedConfig`. Убрать `deleteRemote` из вызова `api.deleteAgent` в UI.

- [x] **Step 4: Запустить тесты и сборку**

Run: `cd frontend && npx vitest run && npx tsc --noEmit && npm run build`
Expected: PASS.

---

### Task 6: Доки, env, скрипты и финальная верификация

**Files:**
- Delete: `scripts/delete-aai-agent.mjs`, `scripts/list-aai-agents.mjs`, `scripts/list-aai-agents-v2.mjs`, `scripts/list-agent-sessions.mjs`
- Modify: `backend/.env.example:38,43-60`, `README.md:49,57,59,60,77,79,150`, `docs/voice-runtime.md:3-5,9-10,16,84,87`
- Modify: `docs/superpowers/plans/2026-11-18-voice-cascade-and-tts-config.md` (заголовок/раздел 6), `docs/superpowers/plans/2026-11-22-voice-language-and-tts-reliability.md` (строка 24), `.opencode/session-memory.md`
- Modify: `graphify-out/` — rebuild

**Interfaces:**
- Consumes: результаты Tasks 1–5.
- Produces: план 18.11 помечен полностью закрытым; `VOICE_ENGINE`/`AAI_ENDPOINT_HOST` отсутствуют в активных доках.

- [x] **Step 1: Удалить и поправить**

Удалить четыре скрипта `*aai*`/`*agent-sessions*`. В `.env.example`, README и `voice-runtime.md` убрать упоминания legacy-ветки, `VOICE_ENGINE`, `AAI_ENDPOINT_HOST`; в `voice-runtime.md` зафиксировать BYO-only и откат через revert+redeploy. В плане 18.11 заменить статус «фазы 4–5 не начаты» на «фазы 0–5 реализованы; план закрыт 25.11»; в плане 22.11 убрать пункт «Phase 4/5 не начато». В session-memory дописать решение.

- [x] **Step 2: Проверить grep-гейт**

Run: `cd C:\Users\gel\Documents\assemblyai && rg -n "assemblyAgentId|agents\.assemblyai\.com|session\.update|fetchLiveAgentIds|aaiEndpointHost|deleteRemote|voiceEngine" backend/src backend/test backend/prisma/schema.prisma frontend/src scripts README.md docs/voice-runtime.md backend/.env.example`
Expected: совпадения только в исторических миграциях и архивном плане 18.11 (appendix/описание); в коде — 0. `twilio_managed` и `Call.assemblySessionId` — разрешённые исключения.

- [x] **Step 3: Полная верификация**

Run: `cd backend && npx vitest run && npm run build && cd ../frontend && npx vitest run && npx tsc --noEmit && npm run build`
Expected: PASS. Затем `graphify update .` — AST-only rebuild, без API-затрат.

- [x] **Step 4: Owner-gate (владелец, не агент)**

Один реальный звонок на активного агента после деплоя: приветствие, ответ на языке звонящего, `end_call`, запись и batch-транскрипт. Подтвердить, что откат выполняется как `git revert` + redeploy. План 18.11 считается закрытым после этого звонка.

**Факт 25.11.2026 (владелец):** звонок `callId=cmwvw6kep0001n62bimnebirx`; IT 0.415 и DE 0.320 отклонены порогом (ответ en), ES 0.838 и DE 0.951/0.963 приняты (ответы es/de); `bargeIns=0`, `toolCalls=1` только на прощании, `reason=end_call`, запись запрошена; `eotToFirstMediaMs` 1.27–1.75 с; TTS-ошибок нет. Деплой и миграция проверены в проде. Откат: code = revert+redeploy, DB = восстановление из бэкапа.

---

## Definition of Done

- [x] Фазы 0–5 плана 18.11 реализованы; статус плана обновлён.
- [x] `VOICE_ENGINE`, `Agent.voiceEngine`, `assemblyAgentId`, inline legacy-bridge и `assemblyai/client.ts` удалены.
- [x] `publishedConfig`/`publishedAt` и JSON-просмотр в UI работают, ключ `voiceEngine` из снапшота убран.
- [x] Backend/frontend тесты и сборки зелёные (backend 41 файл / 376 тестов, frontend 4 файла / 20 тестов).
- [x] Владелец подтвердил один реальный звонок после деплоя (25.11, `cmwvw6kep0001n62bimnebirx`).
