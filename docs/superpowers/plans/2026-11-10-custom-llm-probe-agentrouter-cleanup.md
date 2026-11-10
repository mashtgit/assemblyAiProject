# План: фикс custom LLM в конструкторе агента + чистка AgentRouter

Дата: 2026-11-10 • Репозиторий: `C:\Users\gel\Documents\assemblyai` (callmax SaaS)
Статус: **выполнено** — проба custom-провайдеров исправлена, AgentRouter-модели удаляются миграцией.

## Цель (из запроса)

1. Убрать ложную ошибку `AssemblyAI sync failed: ... no usable access to LLM Gateway model ...` при сохранении агента с custom-моделью (OpenRouter и др.).
2. Custom-модели не имеют отношения к AssemblyAI LLM Gateway — сообщение не должно отправлять пользователя проверять биллинг/Data Controls AssemblyAI.
3. AgentRouter-модели удалить: AgentRouter требует другого подхода и несовместим с Voice Agent API (принимаются только OpenAI-совместимые провайдеры). Оставить OpenRouter.

## Причина (подтверждено)

Цепочка: `PUT /api/agents/:id` → `ensureRemoteAgent` → `updateAssemblyAgent` → `verifyGatewayLlmAccess` (`backend/src/assemblyai/client.ts`).

- `buildLlm` для `llmMode = "custom"` отдаёт `{ base_url: https://openrouter.ai/api/v1, model, api_key: <ключ пользователя> }`.
- Проба отправляла `authorization: <ключ>` — **без префикса `Bearer`**. Это соглашение AssemblyAI Gateway, но не OpenAI-совместимых провайдеров.
- Живой тест OpenRouter `POST /api/v1/chat/completions`:

| Запрос | Ответ |
|---|---|
| без заголовка | `401 "No cookie auth credentials found"` |
| ключ без `Bearer` | `401 "Missing Authentication header"` ← точное совпадение с ошибкой пользователя |
| `Bearer` + неверный ключ | `401 "User not found."` |

- Проба падала → текст ошибки был написан только под кейс Gateway (биллинг, Data Controls, регион) и для custom-провайдера вводил в заблуждение.
- Gateway-режим работал, потому что база — `https://llm-gateway.assemblyai.com/v1`, а AAI принимает голый ключ. Managed-режим пробу не запускает (`llm = []`).

## Что сделано

| Файл | Изменение |
|---|---|
| `backend/src/assemblyai/client.ts` | `verifyGatewayLlmAccess`: для не-Gateway хостов — `Authorization: Bearer <key>`; для AAI Gateway (точный allowlist `llm-gateway.assemblyai.com` / `llm-gateway.eu.assemblyai.com`) — прежний голый ключ. Ошибки разветвлены: Gateway — прежний текст, custom — «Custom LLM probe … failed against <base_url>, проверьте provider API key/model id/base URL». Проба идёт с `redirect: "error"` — user-controlled base_url не может увести запрос редиректом во внутреннюю сеть (SSRF). |
| `backend/test/assemblyai.gatewayVerify.test.ts` | +4 теста (RED→GREEN): Bearer для custom; custom-отказ не упоминает AssemblyAI-аккаунт/биллинг; сетевая ошибка custom не называется «LLM Gateway»; `redirect: "error"`; Gateway по-прежнему без Bearer. |
| `backend/prisma/migrations/20261110120000_remove_agentrouter_llm_models/migration.sql` | Удаляет `ExternalLlmModel` только при совпадении **хоста** с `agentrouter` (не подстроки в пути); затронутые агенты переводятся в `managed` и `status = 'draft'` (входящие звонки берут только `active` — иначе молчащий агент продолжит принимать звонки) до повторной публикации. |

Проверено: `npx vitest run test/assemblyai.gatewayVerify.test.ts` — 7/7; полный `npm test` — 238/238; `npx tsc --noEmit` — чисто. Ревью code-reviewer/security-scanner пройдено: SSRF-redirect и точность миграции исправлены в этом же заходе.

## Выкатка

1. Deploy backend: `prisma migrate deploy` выполняется в `npm start` — миграция удалит AgentRouter-модели, переведёт затронутых агентов на `managed` и снимет их с публикации (`draft`), чтобы не принимать звонки молча.
2. В UI `Dashboard → Agents`: выбрать OpenRouter-модель, «Save (draft)» — красной ошибки быть не должно; в ответе может остаться только реальный текст от OpenRouter при неверном ключе.
3. Повторная публикация агента — `PUT /v1/agents` с custom `llm` проходит как раньше.
4. Агенты, затронутые миграцией, после деплоя видны как `draft` — их нужно открыть и опубликовать заново (уже с managed или OpenRouter-моделью).

## Открытые вопросы / риски

- Проба по-прежнему предполагает OpenAI-совместимую авторизацию (`Bearer`). Провайдеры с иной схемой (например, нативный Anthropic с `x-api-key`) не поддержаны — Voice Agent API их и не принимает.
- Проверено только по OpenRouter (документация Voice Agent `llm`-конфига через docs MCP недоступна — 404). Если AssemblyAI в рантайме шлёт ключ custom-провайдеру иначе, чем Bearer, — это выяснится живым звонком, не сохранением.
- Удаление AgentRouter-строк необратимо (делается миграцией на проде).
