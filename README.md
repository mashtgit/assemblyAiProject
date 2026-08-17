# CallCenter AI — мультитенантный SaaS для голосовых ИИ-агентов

## Идея
Платформа для колл-центров: подключаете свой Twilio-аккаунт → создаёте кампании обзвона → голосовые агенты на AssemblyAI принимают входящие и совершают исходящие звонки.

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

## Особенности и подводные камни

| Проблема | Решение / Статус |
|---|---|
| **Cookie cross-site** (Pages ↔ Railway) | `SameSite=None; Secure` в `auth.routes.ts` (фикс `2e9382a`) |
| **Prisma миграция P3018** (rolled back) | Миграция уже применена в БД; pre-deploy просто `migrate deploy` |
| **VITE_API_URL забыт при сборке** | Добавлен `frontend/.env` (в .gitignore) + Production env в Pages |
| **DATABASE_URL в Railway** | Только через reference `${{ Postgres.DATABASE_URL }}` — ручное копирование ломает encoding |
| **migration.sql UTF-16** | PowerShell `>` пишет UTF-16 с null-байтами → переписывать в UTF-8 (`4bd6cd7`) |

---

## Локальная разработка

```bash
# Backend
cd backend
cp .env.example .env          # заполнить локальные ключи
# DATABASE_URL -> postgresql://localhost:5432/callmax (нужен туннель к Railway Postgres или локальная БД)
npx prisma migrate dev
npm run dev                   # :3000

# Frontend
cd frontend
cp .env.example .env          # VITE_API_URL=http://localhost:3000
npm run dev                   # :5173 (proxy /api -> localhost:3000)
```

**Важно:** Railway Postgres доступен только внутри Railway (`postgres.railway.internal:5432`). Локально нужен Cloudflare Tunnel / ngrok или локальная Postgres.

---

## Текущий статус (авг 2026)
- ✅ Google OAuth — полный цикл работает
- ✅ Dashboard — навигация, guards, logout (не тестирован на проде)
- ✅ Railway backend — деплоится, миграции применяются
- ✅ Cloudflare Pages — фронтенд задеплоен, авто-деплой настроен (GitHub инцидент 17.08 — временно degraded)
- 🔄 **Следующее**: Twilio Connect OAuth + номер + первый звонок через AssemblyAI Voice Agent

---

## Полезные ссылки
- **Railway проект**: `0fe2509b-120a-4bae-8077-62c9633772e4` (env `callmax env`)
- **Cloudflare Pages**: проект `callmax` (аккаунт Mashtmsc@gmail.com)
- **AssemblyAI Voice Agent**: `wss://agents.assemblyai.com/v1/ws` (US, `audio/pcmu`)
- **Session memory**: `.opencode/session-memory.md` (история ключевых решений)