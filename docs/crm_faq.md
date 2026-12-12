# CRM FAQ — карта системы для следующего агента

> Назначение документа: быстрая полная картина CRM-подсистемы CallMax —
> фронтенд, бэкенд, база данных, сущности, шаблоны, модули, агентные
> инструменты, админка, инварианты и грабли. Актуально на 2026-12-12
> (после программы crm-modernization-v2, backlog-closure и аудита).
>
> Сопутствующие документы:
> - `docs/crm-final-report.md` — финальный отчёт программы (§14 спеки)
> - `docs/crm-rollout-and-recovery.md` — деплой/откат/бэкапы/репетиции
> - `docs/crm-api-contract-v1.md` — машинно проверяемый контракт API (38 путей)
> - `docs/code-audit-2026-12-12.md` — аудит качества/безопасности и статус фиксов
> - `docs/crm-verification-2026-12-09.md` — гейты G1–G8, baseline программы
> - План программы (вне репозитория): `C:\Users\gel\.opencode\plan\2026-12-09_crm-modernization-final-plan-v2.md`;
>   план backlog-closure: там же `2026-12-12_crm-backlog-closure.md`;
>   ledger решений: `.superpowers/sdd/2026-12-09_crm-modernization-final-plan-v2/progress.md`

## 1. Общая архитектура

Один репозиторий, три деплой-юнита:

| Часть | Стек | Где живёт |
|---|---|---|
| Backend | Node 22, Fastify 5, Prisma 6, PostgreSQL | Railway, сервис `backend`, корень `backend/` |
| Frontend | React 19, react-router-dom v7, Vite, Tailwind | Cloudflare Pages (`callmax.pages.dev`), корень `frontend/` |
| БД | PostgreSQL 18 (один инстанс, несколько БД) | Railway Postgres (`railway` = прод, `callmax_dev`, `callmax_crm_test`) |

Голос: BYO-каскад AssemblyAI (STT → LLM Gateway/custom → TTS-1/Gemini Vertex)
через Twilio Media Streams. CRM — одна из подсистем; агент может выполнять
CRM-инструменты во время звонка (см. §9).

## 2. Авторизация и роли

Три независимых уровня (не путать!):

1. **Пользователь** — вход через Google OAuth (`backend/src/routes/auth.routes.ts`).
   Сессия: самоподписанный HMAC-SHA256 токен в cookie `session`
   (`backend/src/auth/session.ts`): `httpOnly`, `Secure` в проде,
   `SameSite=None` в проде (Pages↔Railway — разные сайты), TTL из
   `SESSION_TTL_SECONDS` (default 7 дней), отзыва на сервере нет.
   CSRF: мутирующие запросы с чужим `Origin` режутся в `onRequest`
   (`backend/src/security.ts`, allowlist = `FRONTEND_URL`).
2. **Член бизнеса** — `BusinessMember` (пока роль только `owner`). Доступ к
   бизнесу = `requireMembership(businessId, userId)` → 404 `{error:"business not found"}`
   для не-членов (не 403 — не палим существование).
3. **Platform admin** — НЕ пользователь и НЕ роль. Статический bearer из env
   `ADMIN_TOKEN` (`backend/src/admin/services/platform-auth.ts`, сравнение
   `timingSafeEqual`). Пустой токен = весь `/api/admin/*` выключен (403).
   На проде токен задан владельцем (64 hex). Фронт хранит его в
   `sessionStorage` (`callmax.adminToken`) — осознанный принятый риск.

Глобальная безопасность: helmet (без CSP — см. hardening на Pages в §11),
rate-limit 300/min (auth — 30/min), CORS = один `FRONTEND_URL` с credentials.

## 3. База данных

### Окружения
- `railway` — прод (5 бизнесов: 3 beauty_salon, 2 auto_service)
- `callmax_dev` — разработка (`backend/.env` DATABASE_URL)
- `callmax_crm_test` — интеграционные тесты; гард требует суффикс `_test`
  (`backend/test/integration/setup.ts`), `railway`/`callmax_dev` отклоняются

### Таблицы CRM и каталога (Prisma-модели, все пути — `backend/prisma/schema.prisma`)

**Тенант-данные** (все с `businessId`, изоляция — §6):
- `Business` — `userId` (создатель), `name`, `industry`, `config` (Json, см. ниже),
  `planId` → CrmPlan по `key` (onDelete **Restrict**)
- `BusinessMember` — членство; единственный источник прав на бизнес
- `Contact` — `@@unique([businessId, phone])` (E.164), `@@unique([businessId, id])`
- `Employee` — строковая `specialization` (legacy) + M2M-справочник ниже
- `Specialization` + `StaffSpecialization` — справочник специализаций (composite FK)
- `Service` + `ServiceCategory` — услуги и их категории
- `Vehicle` — принадлежит контакту (`contactId`), composite FK на Contact
- `Appointment` — `status` — ключ из конфига бизнеса; `source` manual/agent;
  composite FK на contact/employee/service/vehicle (все Restrict)
- `AppointmentStatus` — tenant-копия каталога статусов (`@@unique([businessId,key])`, kind/isFinal/sortOrder)
- `Activity` — журнал: actorType/actorId, entityType/entityId **без FK**
  (журнал переживает удаление источника), metadata Json (санитизируется)

**Каталог платформы** (не тенант):
- `Industry` (key PK), `CrmModule` (реестр модулей), `IndustryModule`
  (совместимость отрасль×модуль), `CrmPlan` + `PlanModule` (entitlements),
  `BusinessModule` (активация модуля у конкретного бизнеса, из шаблона)
- `CrmTemplate` (lifecycle draft/published/archived) + `CrmTemplateVersion`
  (config Json снимок) + `CrmTemplateModule` (модули шаблона с enabled) +
  `BusinessTemplate` (какой версией создан бизнес, @@unique businessId)

**Отраслевые расширения:**
- `TreatmentRecord` (beauty) — composite FK: contact (обязателен),
  appointment/employee/service (опциональны)
- `RepairOrder` (auto) — composite FK: contact + vehicle обязательны, appointment опционален;
  `number` уникален в бизнесе (409 duplicate_number)

**Агентный слой:**
- `Agent` (+ `businessId` nullable — привязка к бизнесу), `AgentPermission`
  (гранты по инструментам, @@unique[agentId, action])
- `AgentToolExecution` — аудит каждого вызова инструмента (без unique на ключ)
- `AgentIdempotencyKey` — дедупликация мутаций (unique principal+action+key)
- `OutboxEvent` — ТАБЛИЦА ЕСТЬ, СЕРВИС УДАЛЁН (аудит 2026-12-12): никем не пишется

**Прочие:** `User`, `Sessionless`-окружение телефонии: `TwilioAccount`,
`PhoneNumber`, `SaasNumber`, `CarrierForwardCode`, `Call` (`businessId`
nullable, SetNull), `TtsConfig`, `ExternalLlmModel`, `GatewayLlmModel`.

### Composite FK (важно)
`@@unique([businessId, id])` стоит на Contact/Employee/Service/Vehicle/
Appointment/Specialization. Составные FK `(businessId, xId) → (businessId, id)`
— на Appointment (4 шт.), Vehicle.contact, TreatmentRecord (4), RepairOrder (3),
StaffSpecialization (2). БД сама не даст связать записи разных бизнесов —
это backstop поверх прикладных проверок (§6). Опциональные FK с NULL
компонентом пропускаются (MATCH SIMPLE).

### Конфиг бизнеса (`Business.config`, Json)
Актуальная форма (поле `modules` **удалено** в 2026-12-12, не возвращать):
```json
{ "timezone": "Europe/Kyiv",
  "statuses": [{ "key": "booked", "label": "Booked", "kind": "active" }],
  "workingHours": { "mon": [{ "start": "09:00", "end": "18:00" }], ... } }
```
PUT /config стрипает случайный легаси-ключ `modules`, если старый клиент пришлёт.

### Миграции
- Всего 28. CRM-цепочка: `crm_core_expand` → `crm_backfill_catalog` →
  `crm_modules` → `crm_templates` → `crm_industry` → `crm_activity` →
  `crm_agent_auth` → `crm_idempotency` → `crm_composite_fk` → `vehicles_cleanup`
- Политика: SQL только через `migrate diff --script` (или рукописная data-миграция
  по прецеденту backfill — с ревью и репетицией); применение — `migrate deploy`;
  перед продом — свежий дамп + репетиция на restored-копии (см. rollout-док)

## 4. Модули, план, шаблоны — как это работает

### Реестр модулей (8, sortOrder)
`contacts(0) staff(1) services(2) appointments(3) journal(4) vehicles(5) treatments(6) repair_orders(7)`

### Совместимость по отраслям (IndustryModule)
| Модуль | beauty_salon | auto_service |
|---|---|---|
| contacts, staff, services, appointments, journal | ✓ | ✓ |
| vehicles | — | ✓ |
| treatments | ✓ | — |
| repair_orders | — | ✓ |

### Проверка доступа (`backend/src/crm/services/policy.ts`)
Фиксированный порядок: **compatibility → plan → activation → permission**;
причины отказа: `incompatible | not_in_plan | disabled | forbidden`.
- compatible — есть строка IndustryModule для отрасли бизнеса
- entitled — модуль есть в плане бизнеса (`Business.planId`, единственный план `default` включает все 8)
- activated — строка BusinessModule с `enabled=true` (ставится из шаблона при создании)
- permission — для юзеров всегда true (членство уже проверено); для агента — грант (§9)

`evaluateModules()` одним запросом считает всё (для навигации фронта:
`GET /api/businesses/:id/modules` → `{modules:[{key,label,allowed,reason}]}`);
`requireModuleAccess()` — assert-обёртка для роутов (бросает `ModuleAccessDenied`,
industry-роуты превращают любой deny в единый 404).

### Шаблоны
- 2 опубликованных: `beauty_salon` и `auto_service` (ключи = отрасли), lifecycle
  draft → published → archived; каждая правка = новая версия (`CrmTemplateVersion.config`)
- Модули шаблона = его `CrmTemplateModule` строки (enabled) — точно по матрице выше
- Создание бизнеса: `POST /api/businesses` в **одной транзакции** создаёт Business +
  owner-`BusinessMember` + применяет шаблон (`applyTemplate`: BusinessModule-строки
  и BusinessTemplate) — либо по явному `templateVersionId`, либо последняя published
  версия отрасли; нет опубликованного шаблона → 400 `no_published_template`
  (fallback на кодовые дефолты НЕТ)
- Кодовые дефолты `INDUSTRY_TEMPLATES` (`crm/settings/industry-templates.ts`) —
  источник для admin-создания версий и тестов; статусы по умолчанию:
  booked/active, done/completed, cancelled/cancelled

## 5. Бэкенд: структура

```
backend/src/
  server.ts            — точка входа: cors, security, cookie, formbody, websocket, плагины
  security.ts          — helmet, rate-limit, Origin/CSRF-гард (onRequest)
  auth/                — session (HMAC), middleware (authGuard → req.userId)
  routes/              — auth (Google OAuth), agents, twilio*, llm*, ttsConfigs, saasNumbers, calls
  admin/               — platform-admin плагин: preHandler platformAdminGuard на ВСЕ /api/admin/*
    routes/            — templates (CRUD+publish/archive+versions), industries, modules, plans
    services/platform-auth.ts — Bearer ADMIN_TOKEN, timingSafeEqual
  crm/
    index.ts           — регистрация всех CRM-плагинов
    routes/            — businesses, contacts, employees, services, vehicles, journal
    modules/beauty|auto— treatments, repair-orders (гейтятся requireModuleAccess)
    settings/          — business-config (типы), industry-templates (дефолты), validators, status-catalog
    services/          — membership (requireMembership), tenant-scope (assertSameBusiness),
                         authorization (Actor, MODULE_KEYS), policy (evaluateModules),
                         apply-template, activity (recordActivity), contacts, appointments,
                         idempotency (withIdempotency)
    agent/tools/       — registry.ts (9 инструментов), executor.ts (executeCrmTool)
  appointments/        — слоты и CRUD записей: routes.ts + service.ts (findConflict) + slots.ts (tz-математика)
  voice/               — каскад: byoBridge (CRM-инструменты — §9), llm/, tts/, mediaToken.ts
  prisma/schema.prisma, prisma/migrations/
```

**Соглашения об ошибках:** тело ошибки `{ error, code?, field? }`;
не-член бизнеса → 404 `business not found`; чужая сущность в scope → 404 с кодом
`<entity>_not_found` и полем; конфликт слота → 409 `slot_taken`.

## 6. Тенант-изоляция (инвариант №1)

Каждый тенант-роут: `authGuard` → `requireMembership` → проверки связей.
Внутри сервисов — `assertSameBusiness` на каждый внешний id.
Composite FK (§3) — последняя линия. `businessId` берётся только из URL/контекста,
никогда из тела запроса. Executor агента получает бизнес ТОЛЬКО из доверенного
контекста (строка агента в БД), LLM-аргументы с чужим scope отбиваются (`foreign_scope`).

## 7. Фронтенд: структура

```
frontend/src/
  App.tsx                 — дерево роутов (см. ниже), RequireAuth-гард
  lib/api.ts              — клиент дашборда (агенты, permissions, TTS, номера...)  ┐
  crm/api.ts              — клиент CRM: 38 методов, контракт v1                    │ ОБА на VITE_API_URL
  crm/pages/              — MyBusinesses, CreateBusiness (4-шаговый визард), Workspace
  crm/components/
    tabs/                 — ContactsTab(+VehiclesSection), EmployeesSection, ServicesSection,
                            AppointmentsTab, JournalTab, ParamsTab (settings), VehiclesTab,
                            TreatmentsTab, RepairOrdersTab
    workspace/            — WorkspaceLayout (switcher+nav), OverviewPanel (агенты),
                            ModulesPanel (страница enabled-модулей с причинами отказа)
  crm/settings/           — типы+валидация конфига (зеркало бэкендных settings)
  pages/dashboard/        — legacy-дашборд: Agents (+AgentPermissionsPanel), Analytics, Settings...
  admin/                  — api.ts (Bearer из sessionStorage), RequirePlatformAdmin,
                            AdminRoutes, pages/{Templates,Industries,Modules,Plans}Page
  theme/                  — Button и пр. UI-примитивы
```

**Роуты приложения:**
- Дашборд: `/dashboard/*` (агенты, аналитика, настройки)
- `/businesses` — My Businesses; `/businesses/new` — визард создания
- `/businesses/:businessId/crm/*` — Workspace: index=overview, contacts, staff,
  services, vehicles, appointments, treatments, repair-orders, journal, settings, modules
- `/admin/*` — Super Admin (отдельный layout, без дашборд-сайдбара)
- Легаси-редиректы: `/dashboard/crm` → `/businesses`,
  `/dashboard/crm/:businessId` → `/businesses/:businessId/crm`

**Навигация workspace:** `ModuleNav` рендерит только модули с `allowed=true`
из `GET /modules` и имеющие страницу (`MODULE_PATHS` — все 8 теперь с страницами);
overview/modules/settings — фиксированные ссылки. Смена бизнеса сохраняет sub-path
и ремоунтит вкладки (`key={businessId}`).

**VITE_API_URL — критично:** в проде клиент ходит по абсолютному URL бэкенда
(задаётся при сборке Pages). Относительные `/api/...` работают только в dev
(vite-proxy). Оба клиента обязаны использовать `API_BASE` — см. баг из аудита.

## 8. API-карта

- **Контракт v1 (38 путей)** — `docs/crm-api-contract-v1.md`, снапшот проверяется
  `frontend/src/crm/api.contract.test.ts`: businesses CRUD+config+modules+agents assign,
  templates list, contacts/employees/services/vehicles/treatments/repair-orders CRUD,
  appointments CRUD + slots, journal
- **Вне контракта:** `/api/admin/*` (8 путей), `GET|PUT /api/agents/:id/permissions`,
  дашбордные роуты (agents, tts-configs, llm models, phone numbers, saas pool, calls)

## 9. Агентные инструменты (voice → CRM)

9 инструментов (`backend/src/crm/agent/tools/registry.ts`), карта tool→модуль:
`get_business` (без гейта), `list_contacts/create_contact→contacts`,
`list_services→services`, `list_slots/create_appointment/reschedule/cancel→appointments`,
`get_vehicle→vehicles`.

Цепочка вызова: LLM tool_call → мост (`voice/byoBridge.ts`, инструменты экспонируются
только если агент привязан к бизнесу и executor подключён; `end_call` — всегда) →
`executeCrmTool(ctx, {tool, input, idempotencyKey})` где ctx строится сервером из
строки агента (agentId, businessId, callId, correlationId на звонок, principal).
Executor по порядку: известный инструмент → нет чужого businessId во входе →
агент активен → агент привязан именно к этому бизнесу → **грант** `AgentPermission`
на точный инструмент (без гранта — `not_granted`, deny-by-default) → module gate →
same-business проверки → общий сервис → аудит-строка `AgentToolExecution`
(пишется всегда, включая отказы и реплеи). Мутации с ключом идут через
`withIdempotency`: мутация + completed-строка в одном tx; конфликт payload →
`idempotency_conflict`; падение → откат, явный ретрай исполняет заново.
Мост передаёт ключ = LLM tool-call id. UI грантов: Dashboard → Agents → Permissions
(фулл-замена списком; пустой = всё запрещено).

## 10. Журнал (Activity)

`recordActivity` пишется из всех core-мутаций и отраслевых расширений
(best-effort: ошибка логируется, мутацию не ломает). Метадата санитизируется
(ключи `transcript|secret|token|password` срезаются). Страница журнала показывает
только `call` и `appointment` события; звонок получает `businessId` из привязки
агента при входящем создании, терминальный переход эмитится один раз.
Удаление источника журнал не ломает (снапшоты имён в metadata).

## 11. Инварианты и грабли (читать перед правками!)

1. **biznesId-скоуп везде** — любой запрос без него = потенциальная утечка между тенантами.
2. **`config.modules` удалён** (2026-12-12) — не возвращать зеркало; гейты только через модули БД.
3. **Фронт — только через `VITE_API_URL`-клиенты**; относительный `/api` в проде = SPA-fallback HTML.
4. **Миграции:** одна задача = одна миграция; SQL — diff/ревью; прод — только после дампа и репетиции; `migrate dev` против прода запрещён.
5. **Тесты фронта:** jsdom через docblock `// @vitest-environment jsdom`; RTL cleanup вручную (`afterEach(cleanup)`) — globals выключены.
6. **Интеграционные тесты:** только `*_test` БД; файлы последовательны (`fileParallelism: false`); race-тест работает лишь под integration-конфигом.
7. **Моки Prisma в unit-тестах:** после advisory-lock сервисы зовут `$transaction`/`$executeRaw` — моки без них дают 500. Перед пушем — `git status` по теме (урок bc83602).
8. **`findConflict` читает конфиг через BusinessMember** — без строки членства конфликтов не видит никогда.
9. **GitNexus:** индекс локальный (не в git), FTS деградирован; вызов executor из моста статически не виден (deps-инжекция). `AGENTS.md`/`CLAUDE.md`/`.claude/` в рабочем дереве — артефакты analyze, не коммитить без решения.
10. **Чужие изменения в рабочем дереве:** `.opencode/opencode.json*`, удалённые в дереве `AGENTS.md`/specs — не трогать; коммиты только с явным pathspec, никогда `git add -A`.
11. **`railway ssh` не реквотит аргументы** — SQL только stdin-пипеткой из файла; дампы — через bash-скрипт с редиректом (PowerShell ломает кавычки и кодировку).

## 12. Команды

```bash
# backend (из корня репозитория — workdir backend/)
npm test                              # unit (без .env тоже работает)
npm run test:integration              # нужна TEST_DATABASE_URL (*_test)
npm run build                         # prisma generate + tsc
npx prisma migrate status|deploy      # миграции (deploy — и на проде через Railway preDeploy)
npx tsc --noEmit --skipLibCheck

# frontend (workdir frontend/)
npm test && npm run build

# граф знаний после крупных изменений
graphify update .
```
Деплой: push в `main` → Railway (backend, preDeploy = migrate deploy) + Cloudflare Pages.
Откат и бэкапы: `docs/crm-rollout-and-recovery.md`.

## 13. Состояние на 2026-12-12 и бэклог

- Прод: 28 миграций, 5 бизнесов (3 beauty, 2 auto), `/healthz` ok
- Backend unit 71 файл/815 тестов (+race скип в обычном режиме), integration 3/13, frontend 15/77
- **Осталось:** живой голосовой звонок с CRM-tool (ручной шаг владельца);
  Prisma 6→7 (4 high audit — внутри Prisma, не форсили мажор); CSP report-only → enforcing после сбора отчётов;
  таблица OutboxEvent висит без сервиса (можно дропнуть отдельной миграцией при случае)
