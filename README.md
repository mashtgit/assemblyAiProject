# CallCenter AI — мультитенантный SaaS для голосовых ИИ-агентов

## Идея
Платформа для колл-центров: AssemblyAI Voice Agent API + подключаете свой Twilio-аккаунт → создаёте кампании обзвона → голосовые агенты на AssemblyAI принимают входящие и совершают исходящие звонки.

## Цель
Дать бизнесу «колл-центр в коробке» без DevOps: сам Twilio, сам агент, своя аналитика. Мультиаренда — каждый клиент изолирован.

---

## Стек
| Слой | Технологии |
|---|---|
| **Backend** | Fastify (Node/TS), Prisma ORM, PostgreSQL (Railway) |
| **Frontend** | React 19, Vite, Tailwind v4, React Router v7 |
| **Auth** | Google OAuth (server-side cookie sessions, httpOnly, SameSite=None) |
| **Voice AI** | AssemblyAI Voice Agent API (WebSocket, `audio/pcmu` 8kHz для телефонии) |
| **Telephony** | Twilio (Connect OAuth, Voice API) — *планируется* |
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
3. **Voice Agent** (в разработке): Twilio webhook → AssemblyAI Voice Agent WS → транскрипция/LLM/TTS в реальном времени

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
- **Ручной деплой**: `railway up --service backend --detach` (GitHub авто-деплой настроен, но был нестабилен)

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

---

## Текущий статус (сен 2026)
- ✅ Google OAuth — полный цикл работает
- ✅ Dashboard — навигация, guards, logout (не тестирован на проде)
- ✅ Railway backend — деплоится, миграции применяются
- ✅ Cloudflare Pages — фронтенд задеплоен, авто-деплой настроен
- ✅ **Twilio webhooks (voice + status + Caller Name Lookup) — автонастройка при добавлении номера через `POST /api/phone-numbers`**

---

## Twilio Phone Numbers — один номер + его SID/token

Каждый номер добавляется отдельно через `/dashboard/Numbers` (или `POST /api/phone-numbers`)
вместе со своим Twilio Account SID + Auth Token — master или любого sub-аккаунта.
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
- **AssemblyAI Voice Agent**: `wss://agents.assemblyai.com/v1/ws` (US, `audio/pcmu`)
- **Session memory**: `.opencode/session-memory.md` (история ключевых решений)