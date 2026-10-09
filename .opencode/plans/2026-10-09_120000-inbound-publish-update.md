# Inbound Publish + Agent Update (id stability) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish-кнопка исчезает после успешной публикации, а `assemblyAgentId` никогда не меняется при обычном Edit/Save (только при реальном 404-recreate).

**Architecture:** Frontend — условный рендер Publish по `status + assemblyAgentId`; backend — убрать ложные recreate (пин региона + условный patch `assemblyAgentId`), оставив self-healing только на настоящий 404.

**Tech Stack:** React (Inbound.tsx), Fastify + Prisma (agents.routes.ts, assemblyai/client.ts, config.ts), vitest, AssemblyAI Voice Agents REST (`PUT /v1/agents/{id}` — все поля optional, возвращает 200 с тем же id).

---

## Current context / findings (read-only research)

**Docs (проверено по живому поиску, `manage-agents#update-an-agent` + `api-spec/update-agent`):**
- `PUT /v1/agents/{agent_id}` — «accepts the same body as create, but **every field is optional**. Send only what changes. Returns `200` with the updated record». Ответ содержит тот же `id` — update **никогда не меняет id** на стороне AssemblyAI.
- `DELETE /v1/agents/{agent_id}` → `204`. Отдельно подтверждено при создании скрипта удаления.
- Номер привязан к id (`PUT phone-numbers/{number}/agent {"agent_id"}`), поэтому смена id разрывает привязку — требование стабильности обосновано.

**Код publish (проблема 1):**
- `frontend/src/pages/dashboard/Inbound.tsx:133-139` — `publish(id)` делает `api.publishAgent(id)` + `load()`. Возврат бэка (`{agent, assemblyAgentId}`) игнорируется, состояние обновляется только через `load()`.
- `Inbound.tsx:237` — кнопка `Publish` рендерится **безусловно** для каждой строки; меняется только `title` (`active` → "Re-publish…"). Поэтому после успеха (`status: "active"`) кнопка остаётся — это и есть баг.
- Бэк `backend/src/routes/agents.routes.ts:369-426` — publish выставляет `status: "active"` + `assemblyAgentId` + `publishedConfig`. Фронт после `load()` имеет все данные чтобы кнопку скрыть.

**Код update (проблема 2) — подозрение пользователя частично НЕ подтвердилось:**
- Обычный путь `PUT /api/agents/:id` (`agents.routes.ts:154-347`): `prisma.agent.update` → если `existing.assemblyAgentId` и `remoteSyncNeeded(updates)` → `ensureRemoteAgent(config, existing.assemblyAgentId, …)` → `client.ts:136-172`: GET → PUT **тот же id**, возврат `{id: assemblyAgentId, recreated: false}`. Id стабилен.
- `ensureRemoteAgent` меняет id **только** при 404 (`GET 404` → create без update; `PUT 404` + повторный `GET 404` → create). Покрыто тестами `backend/test/assemblyai.ensure.test.ts` (7 кейсов).
- Ложный recreate возможен через **регион**: `config.ts:41` — `AAI_ENDPOINT_HOST ?? "agents.assemblyai.com"` (geo-routed). По `scripts/list-aai-agents-v2.mjs:1-13` и session-memory агенты живут в US-сторе и видны **только** через `agents.us.assemblyai.com`; запрос с неверного региона даёт `404 agent_not_found` → `ensureRemoteAgent` решает что агент удалён → `POST` create → **новый id пишется в БД**. Это главный кандидат на наблюдаемую «смену id при save».
- Вторичный шум: `agents.routes.ts:419` (publish) безусловно перезаписывает `assemblyAgentId: ensured.id` даже когда `recreated: false` (тот же id — безвредно, но маскирует проблему); `agents.routes.ts:330-334` (PUT) — патчит условно, корректно.
- `remoteSyncNeeded` (`client.ts:177-179`) возвращает `true` даже для локальных полей (`maxDurationSeconds`) — каждый Save дергает remote PUT (id не меняет, но лишний вызов + refresh `publishedConfig`). Тест `assemblyai.ensure.test.ts:86-88` это закрепляет как намеренное.

## Proposed approach

1. **Publish:** скрывать кнопку когда `a.status === "active" && a.assemblyAgentId`; вместо неё показать бейдж `Synced • aai` (статус-колонка уже показывает `active • aai`, достаточно скрытия). Ручной re-publish остаётся доступен через Edit→Save (auto-sync) — отдельный re-sync не нужен.
2. **Update/id:** не менять сам `ensureRemoteAgent` (тесты зелёные, логика верная), а убрать ложный 404: заteleжить бэк на `agents.us.assemblyai.com` (env прод + default), сделать patch `assemblyAgentId` строго условным везде, добавить регресс-тест «PUT published agent → тот же assemblyAgentId». Дополнительно залогировать host при recreate чтобы следующий инцидент диагностировался сразу.

## Step-by-step plan

### Task 1: Скрыть Publish после успешной публикации

**Files:**
- Modify: `frontend/src/pages/dashboard/Inbound.tsx:233-240` (строка таблицы, колонка действий)
- Test: ручная проверка в браузере (фронт-тестов в репо нет — см. риски)

- [ ] **Step 1: Применить условный рендер**

```tsx
{a.status === "active" && a.assemblyAgentId ? null : (
  <Button size="sm" variant="secondary" onClick={() => publish(a.id)} title={a.status === "active" ? "Re-publish to AssemblyAI (re-sync remote config)" : "Publish to AssemblyAI"}>Publish</Button>
)}
```

Полный контекст места (заменить только кнопку Publish внутри `space-x-1` блока, остальные кнопки не трогать):

```tsx
<td className="px-4 py-2 text-right space-x-1">
  <Button size="sm" variant="ghost" onClick={() => openConfig(a)} title={...}>JSON</Button>
  {a.status === "active" && a.assemblyAgentId ? null : (
    <Button size="sm" variant="secondary" onClick={() => publish(a.id)} title="Publish to AssemblyAI">Publish</Button>
  )}
  <Button size="sm" variant="ghost" onClick={() => editAgent(a)}>Edit</Button>
  <Button size="sm" variant="ghost" onClick={() => setConfirmDel(a)}>Delete</Button>
</td>
```

- [ ] **Step 2: Проверить сборку фронта**

Run: `cd frontend && npm run build`
Expected: `tsc + vite build` чисто (сейчас ~301 kB / gzip ~91 kB, рост не ожидается)

- [ ] **Step 3: Проверить вручную (dev или прод)**

1. Создать draft-агента → в таблице видна кнопка Publish.
2. Нажать Publish → после `load()` строка показывает `active • aai`, кнопки Publish нет.
3. Обновить страницу → кнопки Publish по-прежнему нет (состояние из `GET /api/agents`, не локальное).
4. Draft без публикации → кнопка Publish на месте.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/pages/dashboard/Inbound.tsx
git commit -m "fix(inbound): hide Publish after successful publish"
```

### Task 2: Запинить регион AAI хоста (убрать ложные recreate)

**Files:**
- Modify: `backend/src/config.ts:41` (default хоста)
- Modify: `backend/.env.example` (задокументировать пин)
- Deploy note: ~~выставить~~ `AAI_ENDPOINT_HOST=agents.us.assemblyai.com` в Railway `backend` (callmax env) вручную через dashboard (CLI добавляет `\n` — см. session-memory) — **уже переключено пользователем 09.10 (было `agents.assemblyai.com`); при деплое убедиться что значение сохранилось и редеплой его не откатил**

- [ ] **Step 1: Сменить default с geo-routed на US**

```ts
aaiEndpointHost: env.AAI_ENDPOINT_HOST ?? "agents.us.assemblyai.com",
```

- [ ] **Step 2: Задокументировать в `backend/.env.example`**

```
# AssemblyAI Voice Agents region host. Agent ids are region-scoped:
# agents created via the US store are ONLY visible on agents.us.*.
# The bare agents.assemblyai.com is geo-routed and 404s from the wrong
# region, which the backend would misread as "deleted" and recreate
# (new assemblyAgentId). Keep US-pinned unless the account moves to EU.
AAI_ENDPOINT_HOST=agents.us.assemblyai.com
```

- [ ] **Step 3: Проверить**

Run: `cd backend && npm run build`
Expected: `prisma generate + tsc` чисто

- [ ] **Step 4: Commit**

```bash
git add backend/src/config.ts backend/.env.example
git commit -m "fix(aai): pin default endpoint host to US store"
```

### Task 3: Условный patch assemblyAgentId в publish + лог хоста при recreate

**Files:**
- Modify: `backend/src/routes/agents.routes.ts:409-421` (publish else-ветка)
- Modify: `backend/src/routes/agents.routes.ts:302-310` (лог перед ensure в PUT) — минимальный `req.log.info`
- Test: `backend/test/agents.publish.id-stable.test.ts` (новый, vitest + fastify inject или unit на сбор patch — см. шаг 1)

- [ ] **Step 1: Написать падающий тест — publish существующего id не перезаписывает его**

```ts
// backend/test/agents.publish.id-stable.test.ts
import { describe, expect, it, vi } from "vitest";

// Мокаем ensureRemoteAgent как "обновил in place": тот же id, recreated: false.
// Ожидание: prisma.agent.update вызван БЕЗ assemblyAgentId в data
// (перезапись тем же значением маскирует баги; патчить только при recreated).
// Минимальный вариант без поднятия fastify: unit-тест хелпера сборки patch,
// либо inject-тест POST /api/agents/:id/publish с моком client.ts.
// Выбрать inject если в репо уже есть fastify-inject harness (см. session.test.ts),
// иначе unit на вынесенный buildPublishPatch().
```

Примечание исполнителю: если вынос хелпера `buildPublishPatch(snapshot, ensured)` из route-хендлера дешевле чем inject-harness — вынести, тест на него. Не плодить два harness.

- [ ] **Step 2: Запустить, убедиться что падает**

Run: `cd backend && npx vitest run test/agents.publish.id-stable.test.ts`
Expected: FAIL (текущий код всегда пишет `assemblyAgentId: ensured.id`)

- [ ] **Step 3: Минимальная правка publish-ветки**

```ts
} else {
  // self-healing: stale assemblyAgentId (404) -> recreate remotely, persist new id
  const ensured = await ensureRemoteAgent(config, agent.assemblyAgentId, {
    name: agent.name,
    systemPrompt: agent.systemPrompt,
    greeting: agent.greeting,
    voice: agent.voice,
    llm,
    tools: [END_CALL_TOOL],
  });
  const data: Record<string, unknown> = {
    status: "active",
    publishedConfig: { ...snapshot, assemblyAgentId: ensured.id } as never,
    publishedAt: new Date(),
  };
  if (ensured.recreated) data.assemblyAgentId = ensured.id; // id меняется ТОЛЬКО при recreate
  const updated = await prisma.agent.update({ where: { id }, data });
  return { agent: updated, assemblyAgentId: ensured.id };
}
```

- [ ] **Step 4: Добавить лог хоста перед ensure (PUT-путь, 2 строки)**

```ts
if (ensured.recreated) {
  req.log.warn({ oldId: existing.assemblyAgentId, newId: ensured.id, host: config.aaiEndpointHost }, "aai agent recreated (GET 404 on this host)");
  patch.assemblyAgentId = ensured.id;
  note = `Remote agent was missing in AssemblyAI, re-created (new id ${ensured.id}).`;
}
```

- [ ] **Step 5: Тесты зелёные + сборка**

Run: `cd backend && npx vitest run`
Expected: все зелёные (было 84/84 на 17.09 + новые)

Run: `cd backend && npm run build`
Expected: чисто

- [ ] **Step 6: Commit**

```bash
git add backend/src/routes/agents.routes.ts backend/test/agents.publish.id-stable.test.ts
git commit -m "fix(agents): keep assemblyAgentId stable unless remote recreated"
```

### Task 4: Сквозная проверка стабильности id

**Files:** нет (верификация)

- [ ] **Step 1: Живая проверка на dev/staging**

1. `GET /api/agents` → записать `assemblyAgentId` опубликованного агента.
2. Edit → поменять greeting → Save changes → `GET /api/agents/:id` → `assemblyAgentId` тот же; в ответе PUT нет `warning` про re-created.
3. Нажать Publish повторно (прямой POST, UI-кнопки уже нет) → id тот же.
4. Проверить лог бэка: нет строки `aai agent recreated`.

- [ ] **Step 2: Прод-чек после деплоя**

Run (заменить id): `node scripts/list-aai-agents-v2.mjs --json | grep <assemblyAgentId>`
Expected: агент виден на `agents.us.assemblyai.com`, звонки идут на него же.

## Files likely to change

- `frontend/src/pages/dashboard/Inbound.tsx` — условный Publish
- `backend/src/config.ts` — default хоста US
- `backend/.env.example` — документ пина
- `backend/src/routes/agents.routes.ts` — условный patch + лог
- `backend/test/agents.publish.id-stable.test.ts` — новый регресс-тест
- Railway env (вручную, не коммит): `AAI_ENDPOINT_HOST=agents.us.assemblyai.com`

Явно НЕ трогать: `backend/src/assemblyai/client.ts` (`ensureRemoteAgent` корректен, покрыт тестами), `frontend/src/lib/api.ts` (сигнатуры те же), `scripts/*` (диагностика уже регион-aware).

## Tests / validation

- `cd backend && npx vitest run` — весь набор + новый тест (цель: всё зелёное)
- `cd backend && npm run build` — prisma + tsc чисто
- `cd frontend && npm run build` — tsc + vite чисто
- Ручной сценарий Task 1 Step 3 + Task 4 (publish→скрытие, edit→тот же id)

## Risks, tradeoffs, open questions

- **Re-publish станет недоступен из UI.** Сейчас кнопка на active — это ручной re-sync при рассинхроне. После скрытия re-sync только через Edit→Save (авто-PUT). Призрак-агенты (PUT 2xx на удалённого, см. коммент `client.ts:133-135`) чинятся auto-heal при следующем Save — приемлемо. Если нужен явный re-sync, альтернатива: оставить кнопку но `disabled` с тултипом «Published». Дешевле скрыть (YAGNI) — **решение подтверждено пользователем 09.10: после успешной публикации Publish скрывать полностью**, чтобы не вводить в заблуждение.
- **Пин US ломает EU-аккаунты.** Аккаунт и прод (Railway US-East) сейчас US; EU-сторедж не используется. Если позже появится EU — пин должен стать per-tenant, а не глобальным. Пока YAGNI.
- **Фронт без тестов.** В репо нет frontend-тестов; Task 1 проверяется только сборкой + руками. Заводить vitest/RTL ради одной кнопки — overkill, отложено.
- **PUT дергает remote даже на локальные поля** (`remoteSyncNeeded` true всегда). Id не меняет, но каждый Save = лишний PUT + refresh `publishedConfig`. Оставлено как есть (покрыто тестом как намеренное); оптимизация — отдельным тикетом если будет мешать.
- **Railway env (переключено пользователем 09.10, было `agents.assemblyai.com`):** в проде теперь `AAI_ENDPOINT_HOST=agents.us.assemblyai.com`. Ложные 404 → recreate должны прекратиться уже сейчас (старый код тоже читает этот env). При деплое Task 2 проверить что значение на месте. Статус: закрыто, осталось наблюдение в Task 4.
