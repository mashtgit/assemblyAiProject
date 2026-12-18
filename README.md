# `CallMax` — мультитенантный SaaS для голосовых ИИ-агентов (phone call agents).

## Идея
Платформа для малово бизнеса: подключаете свой Twilio-аккаунт → создаёте голосовых агентов → они принимают входящие звонки (outbound отложен). 
Голосовой стек — два стабильных варианта, оба проверены живыми звонками (02.12.2026), различаются только финальным TTS:
- 1. `assemblyai-stt-3-7-realtime-agent` → AssemblyAI LLM Gateway → `assemblyai-tts-1` (`Default`, en/es/de/fr/it/pt; язык ответа объявляется модельным тегом и задаёт TTS-сессию).
- 2. `assemblyai-stt-3-7-realtime-agent` → AssemblyAI LLM Gateway → `custom TTS` CallMax (по умолчанию Gemini 3.8 Flash TTS на Vertex AI, любые языки).
`custom TTS` предоставляется приложением `CallMax`; архитектура рассчитана на добавление других TTS-провайдеров через `TtsConfig` + адаптеры.

## Цель
Дать бизнесу «колл-центр в коробке» без DevOps: сам Twilio, сам агент, своя аналитика. Мультиаренда — каждый клиент изолирован.

---

## Стек
| Слой | Технологии |
|---|---|
| **Backend** | Fastify (Node/TS), Prisma ORM, PostgreSQL (Railway) |
| **Frontend** | React 19, Vite, Tailwind v4, React Router v7 |
| **Auth** | Google OAuth (server-side cookie sessions, httpOnly, SameSite=None) |
| **Voice AI** | AssemblyAI STT 3.7 + LLM Gateway/custom + TTS (AAI TTS-1 / Gemini 3.8 TTS) |
| **Telephony** | Twilio Voice + Media Streams (bidirectional, μ-law 8 kHz) |
| **Infra** | Railway (backend + Postgres), Cloudflare Pages (frontend) |

---

## Архитектура (монорепо)
```
assemblyai/
├── backend/          # Fastify API
│   ├── src/
│   │   ├── routes/   # /auth/*, /api/*
│   │   ├── auth/     # Google OAuth, cookie sessions
│   │   ├── db/       # Prisma client
│   │   └── server.ts
│   └── prisma/schema.prisma
└── frontend/         # React SPA
    ├── src/
    │   ├── pages/    # Home, Login, Dashboard/*
    │   ├── components/layout/  # PublicLayout, DashboardLayout
    │   ├── lib/      # api.ts (VITE_API_URL), auth.tsx
    │   └── App.tsx   # роутинг + guards
    └── vite.config.ts
```

**Ключевые потоки:**
1. **Auth**: `/login` → Google OAuth → Railway `/auth/google/callback` → upsert User → cookie → redirect `/dashboard`
2. **Dashboard**: protected routes (`RequireAuth`), сайдбар навигации, `/auth/me` для проверки сессии
3. **Voice cascade:** Twilio webhook → Media Streams → STT 3.7 → LLM Gateway/custom → TTS → Twilio media. BYO — единственный голосовой путь; откат — `git revert` + redeploy.
4. **CRM:** `Business` (мультитенант через `BusinessMember`) → настройки (таймзона, часы, закрытые даты, статусы) → запись клиента через календарь и слоты → жизненный цикл статусов и журнал; голосовой агент может работать с CRM через разрешённые инструменты.

### Голосовая архитектура (текущее состояние)

- **STT:** `assemblyai-stt-3-7-realtime-agent`, `pcm_mulaw`/8000, `mode=balanced`, `language_detection=true`.
- **LLM:** LLM Gateway (`gemini-3.6-flash` по умолчанию) или custom OpenAI-compatible. `managed` удалён.
- **TTS:** default `assemblyai-tts-1` (EN/ES/DE/FR/IT/PT); custom Gemini `gemini-3.8-flash-tts` (132 языков, `AUDIO_MULAW` 8k μ-law) на **Gemini Enterprise Agent Platform (Vertex AI)**, `generateContent`/`streamGenerateContent`, location `global`/`us`/`eu`, **без API-ключа**: OAuth2 сервисный аккаунт; `GEMINI_PLATFORM_API` в Railway содержит single-line **JSON сервисного аккаунта** (не `GCP_CREDENTIALS`, не API-ключ; bare key — legacy Gemini API), платформенная модель CallMax, в БД и в API его нет.
- **Язык:** STT определяет язык реплики (`language_codes` отправляются только если заданы в агенте); кириллица/арабский и др. письменности исправляют ошибочный лейбл STT. Pipeline 1 (`assemblyai-tts-1`): модель отвечает только на en/es/de/fr/it/pt и ставит в начале ответа тег языка — по нему открывается TTS-сессия; язык вне шести → чистый английский ответ. Pipeline 2 (custom Gemini): Gemini говорит на языке текста, без фиксированного языка сессии. `languageCodes` агента — общее множество поддерживаемых языков/стеринг STT (пусто = все). Неясная/искажённая речь → просьба повторить.
- **Activate:** только локально валидирует runtime/LLM/TTS и переводит агента в `active`; ничего не создаёт и не обновляет во внешнем API. Любое редактирование active-агента возвращает его в `draft` и требует повторного Activate.
- **Media Stream auth:** TwiML передаёт подписанный ограниченный по времени call-token в `start.customParameters`; WebSocket не принимает аудио без валидного token + `callId` + `agentId`.
- **Откат:** `git revert` + redeploy; отдельного legacy-движка и kill switch больше нет.
- **Единственная актуальная справка:** `docs/voice-runtime.md` — runtime-механизмы, security boundaries и verification gate. Архивные планы удалены из репозитория; их полные тексты остаются в истории git (`git log --all -- docs/superpowers/plans/`). Каталог `docs/` не отслеживается git (см. `.gitignore`) — файлы существуют только локально, из свежего клона недоступны; это относится ко всем ссылкам `docs/…` в этом README.

---

## CRM-система

Модуль записи клиентов и ведения клиентской базы для малого бизнеса (beauty salon / auto service). Мультитенант: каждый `Business` доступен участникам через `BusinessMember`; конфиг бизнеса (`Business.config`) хранит таймзону, статусы и расписание.

**Возможности**
- **Настройки** (`/businesses/:businessId/crm/settings`): IANA-таймзона (все моменты хранятся в UTC, отображаются и трактуются в поясе бизнеса), настраиваемые статусы записей, часы работы (общий диапазон + перерыв + исключения по дням), выходные, закрытые даты (календарь с выбором конкретных дат, а не диапазонов), каталог услуг с длительностью.
- **Запись на приём** (`/businesses/:businessId/crm/appointments`): контакт → услуга → сотрудник → календарь (прошедшие дни, выходные и закрытые даты недоступны) → слоты с шагом 15 минут из рабочих часов за вычетом занятых записей сотрудника. Длительность берётся из услуги, `endsAt` вычисляется сервером; просроченные слоты скрываются по реальному времени. Перенос — кнопкой **Move** через тот же выбор слота.
- **Статусы записей** настраиваются с видом `active` / `completed` / `cancelled`: `booked` (active) держит слот; `done` (completed) — только после старта записи; `cancelled` — в любой момент, сразу освобождает слот и до старта записи может быть возвращена (**Reopen**). Момент решения фиксируется (`cancelledAt` / `completedAt`); финальные действия — с подтверждением.
- **Справочники:** контакты, услуги, сотрудники (привязка к услугам `EmployeeService`), автомобили; для автосервиса — заказ-наряды (`RepairOrder`, опционально ссылаются на запись).
- **Журнал** (`Activity`) — события звонков и записей со снимком имён; переживает удаление сущностей.
- **Модули и права:** включение модулей по индустрии, плану и настройке бизнеса (`BusinessModule`).
- **CRM-инструменты голосового агента:** `get_business`, `get_business_hours`, `list_contacts`, `create_contact`, `list_services`, `list_employees`, `list_slots`, `create_appointment`, `reschedule_appointment`, `cancel_appointment`, `get_vehicle`. Доступ — по персональным grant'ам (`AgentPermission`, deny-by-default), каждый вызов пишется в аудит (`AgentToolExecution`).

**Где в коде**
- Backend: `backend/src/crm/` — `routes/` (REST `/api/businesses/*`), `services/` (`appointments`, `schedule`, `slots`, `conflict`, `policy`, …), `settings/` (валидаторы конфига, шаблоны индустрий), `agent/tools/`; админка шаблонов — `backend/src/admin/routes/templates.routes.ts`.
- Frontend: `frontend/src/crm/` — `api.ts`, `types.ts`, `time.ts`/`calendar.ts`, `components/tabs/*`, `pages/{CreateBusiness,MyBusinesses,Workspace}.tsx`.
- Миграция legacy-конфига расписания: `backend/scripts/migrate-working-hours-config.ts` (опционально; новый код нормализует старые конфиги при чтении).

---

## Деплой — критически важные детали

### Backend (Railway)
- **Service**: `backend` (rootDirectory=`backend`)
- **Pre-deploy**: `npx prisma migrate deploy` (автоматически при каждом деплое)
- **Env vars** (в Railway UI):
  - `DATABASE_URL` = `${{ Postgres.DATABASE_URL }}` (reference! не копировать вручную — ломает переносы строк)
  - `FRONTEND_URL` = `https://callmax.pages.dev` (для CORS и cookie SameSite)
  - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`
  - `SESSION_SECRET`, `SESSION_TTL_SECONDS=604800`
  - `PUBLIC_BASE_URL=https://backend-callmax-env.up.railway.app`
  - `ASSEMBLYAI_API_KEY`
  - `AAI_STREAMING_HOST=streaming.us.assemblyai.com`, `AAI_TTS_HOST=tts.us.assemblyai.com`, `AAI_LLM_GATEWAY_URL=https://llm-gateway.assemblyai.com/v1`, `AAI_STT_MODE=balanced`
- **Деплой**: автоматический при push в `main` через GitHub-интеграцию Railway (`rootDirectory=backend`, pre-deploy `npx prisma migrate deploy`)

### Frontend (Cloudflare Pages)
- **Project**: `callmax` → `https://callmax.pages.dev`
- **Build config**:
  - Root directory: `frontend`
  - Build command: `npm run build`
  - Output directory: `dist`
- **Environment variable (Production)**: `VITE_API_URL=https://backend-callmax-env.up.railway.app`
  - **БЕЗ ЭТОГО**: `API_BASE=""` → кнопка «Войти» ведёт на `/auth/google` самого Pages → 404 → редирект на главную
- **GitHub авто-деплой**: подключить Cloudflare Pages GitHub App → Settings → Connect to Git

### Google Console
- Authorized redirect URI: `https://backend-callmax-env.up.railway.app/auth/google/callback` (точный!)
- Изменения применяются с задержкой ~2–5 мин (кеш)

---

## Локальная разработка

**Принцип dev/prod:** `.env` файлы — только для локали (`gitignored`, не деплоятся). Прод-переменные задаются в платформах: Railway (backend) и Cloudflare Pages (frontend). Код не ветвится на `if dev` — разница только в env.

|  | DEV (локально) | PROD (деплой) |
|---|---|---|
| **Frontend `VITE_API_URL`** | `""` (пусто) → через `vite.config.ts` proxy на `http://localhost:3000` (без CORS) | `https://backend-callmax-env.up.railway.app` в Cloudflare Pages → Settings → Environment variables |
| **Backend `DATABASE_URL`** | `altaria.proxy.rlwy.net:52182` — публичный TCP proxy Railway (без Docker/WSL, без `railway run`) | `${{ Postgres.DATABASE_URL }}` reference (`postgres.railway.internal`) в Railway |
| **Backend `FRONTEND_URL`** | `http://localhost:5173` | `https://callmax.pages.dev` |
| **Google redirect** | `http://localhost:3000/auth/google/callback` | `https://backend-callmax-env.up.railway.app/auth/google/callback` |

```bash
# 1. Зависимости (из корня)
npm --prefix backend install
npm --prefix frontend install

# 2. Env — скопируйте шаблоны (в репо только .env.example)
Copy-Item backend/.env.example backend/.env   # заполните GOOGLE_* если пусто, SESSION_SECRET уже сгенерирован
Copy-Item frontend/.env.example frontend/.env # оставьте VITE_API_URL="" для proxy-режима
# Для DATABASE_URL (без Docker/WSL): proxy уже создан
#   railway tcp-proxy list --service Postgres --json  # проверьте endpoint
#   Скопируйте URL в backend/.env: postgresql://postgres:<PASSWORD>@altaria.proxy.rlwy.net:52182/railway

# 3. Backend — без Docker/WSL (через публичный TCP proxy, без `railway run`)
# ВАЖНО: Prisma ищет schema.prisma относительно текущей папки.
cd backend
npx prisma migrate dev                 # использует DATABASE_URL из backend/.env (proxy)
npm run dev                            # :3000
cd ..

# Альтернатива без proxy (через railway run, internal host):
# cd backend; railway run npx prisma migrate dev
# cd backend; railway run npm run dev   # DATABASE_URL=postgres.railway.internal туннелируется

# Альтернатива: локальный Postgres — в backend/.env раскомментируйте
# DATABASE_URL=postgresql://postgres:postgres@localhost:5432/callmax
# cd backend; npm run dev

# 4. Frontend — отдельным терминалом
cd frontend; npm run dev               # :5173 (proxy /auth/* -> localhost:3000)
# или из корня: npm --prefix frontend run dev
```

**Как работает proxy (dev-only):**
- **Frontend** `vite.config.ts` → `server.proxy` проксирует только `/auth/*` и `/api/*` на `http://localhost:3000`. В проде (`vite build` на Cloudflare Pages) прокси не участвует — фронт ходит по абсолютному `VITE_API_URL`. Поэтому dev-настройки не засоряют production build.
- **Backend** `DATABASE_URL` для локали — публичный TCP proxy `altaria.proxy.rlwy.net:52182` (создан `railway tcp-proxy create --service Postgres --port 5432`). В проде — internal `postgres.railway.internal` через `DATABASE_URL=${{ Postgres.DATABASE_URL }}`. Код не ветвится, разница только в env.

**БД: dev и prod — разные базы одного инстанса Railway (проверено 09.12.2026).** Отдельной локальной Postgres нет: dev `backend/.env` через TCP proxy (`altaria.proxy.rlwy.net:52182`) указывает на базу **`callmax_dev`**, а backend-сервис в проде (`DATABASE_URL=${{ Postgres.DATABASE_URL }}`) — на базу **`railway`**. Поэтому `npx prisma migrate dev` из `backend/` применяет миграцию **только к dev-базе**; в prod изменения попадают только через `npx prisma migrate deploy` на деплое (идемпотентно, автоматически при пуше в `main`). Правило аддитивности сохраняется: только additive-миграции (`expand → backfill → enforce`), для неаддитивных — сначала бэкап БД. Откат: `git revert` + redeploy + восстановление БД из бэкапа. Вариант с localhost (`DATABASE_URL=postgresql://postgres:postgres@localhost:5432/callmax`) — исключение, а не текущий режим. Состояние гейтов и счётчики строк — `docs/crm-verification-2026-12-09.md`; реализация — ветка `crm-modernization-v2` по плану `.opencode/plan/2026-12-09_crm-modernization-final-plan-v2.md` (этот план заменяет старые рекомендованные фазы).

---

## Текущий статус (ноя 2026)
- ✅ Google OAuth, Dashboard, Railway backend, Cloudflare Pages.
- ✅ Twilio webhooks + номера + recording/transcript.
- ✅ **BYO voice cascade** — единственный голосовой путь; детали — `docs/voice-runtime.md`; откат — `git revert` + redeploy и восстановление БД из бэкапа.
- ✅ **CRM** — запись клиентов (календарь + слоты), настройки расписания/таймзоны/закрытых дат, статусы записей, журнал, модули, CRM-инструменты агента (см. раздел «CRM-система»).

---

## Twilio Phone Numbers — один номер + его SID/token

Зарегистрированные пользователи создают конфигурацию `call AI Agent` на панели управления.
Есть два варианта добавления номера:

- 1. Пользователь добавляет номер из своей учетной записи twilio, вместе со своим Twilio Account SID + Auth Token — master или любого sub-аккаунта.
- 2. Пользователь добавляет свой реальный номер и настраивает переадресацию вызовов на своем смартфоне. Номер для переадресации вызовов предоставляется приложением `CallMax`.

Отдельного блока «сохранить SID/token» больше нет: креды хранятся per-номер
(`TwilioAccount` 1→N на юзера), бэкенд **автоматически**:

1. Проверяет креды живьём и что номер принадлежит именно этому аккаунту (`GET IncomingPhoneNumbers?PhoneNumber=...` кредми номера — strict, без fallback на master).
2. На этом номере (IncomingPhoneNumber `PN…`) выставляет:
   - `VoiceUrl = https://<backend>/twilio/voice`
   - `StatusCallback = https://<backend>/twilio/status`
   - `VoiceCallerIdLookup = true|false` (через чекбокс **Caller Name Lookup** в UI — по номеру, не по агенту).
3. Сохраняет `twilioSid` (PN…) и `callerNameLookup` в `PhoneNumber`, привязывая номер к своему `TwilioAccount`.
В списке видна только маска (`ACxxxx…****` + `last4` токена). Голосовые конфиги `callmax-rec`/`callmax-trx`
создаются кредми владеющего аккаунта и хранятся per-account. Старые `POST|DELETE /api/twilio-account` → `410 deprecated`.

**Если номер уже имеет чужой VoiceUrl** (пользователь настроил его вручную в Twilio Console) — бэкенд **не перезаписывает**,
а возвращает статус `foreign_webhook` с текущим URL. В UI появляется кнопка **Override** с подтверждением.

Для уже сохранённых номеров без `twilioSid` — кнопка **Configure now** в таблице (или `POST /api/phone-numbers/:id/reconfigure`).
Принудительная перезапись — `POST /api/phone-numbers/:id/override`.

Параметры запроса к Twilio (официальная REST API, `2010-04-01`):
- `POST /Accounts/{AC}/IncomingPhoneNumbers/{PN}.json`
- Body: `VoiceUrl`, `VoiceMethod=POST`, `StatusCallback`, `StatusCallbackMethod=POST`, `VoiceCallerIdLookup`.

---

## Полезные ссылки
- **Railway проект**: `0fe2509b-120a-4bae-8077-62c9633772e4` (env `callmax env`)
- **Cloudflare Pages**: проект `callmax` (аккаунт Mashtmsc@gmail.com)
- **AssemblyAI voice (BYO)**: STT `wss://streaming.us.assemblyai.com/v3/ws`, TTS `wss://tts.us.assemblyai.com/v1/ws`, Gateway `https://llm-gateway.assemblyai.com/v1`
- **Session memory**: `.opencode/session-memory.md` (краткая память решений)
- **Voice runtime (актуально)**: `docs/voice-runtime.md`; исторические планы удалены из репозитория (доступны в git history)
