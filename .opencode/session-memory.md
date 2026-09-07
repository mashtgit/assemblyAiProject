# Session Memory — AssemblyAI / CallMax

## Objective
Мультитенантный SaaS для колл-центров: Google OAuth вход, Twilio звонки, AssemblyAI Voice Agent API (только серверный ключ). Монorepo frontend/ + backend/.

## Architecture (зафиксирована с пользователем)
- Backend: Fastify + Prisma + Postgres на Railway (сервис `backend`, rootDirectory=backend)
- Frontend: React 19 + Vite + Tailwind v4 на Cloudflare Pages
- Google Auth: server-side cookie-сессии, поле `password` отсутствует
- AssemblyAI Voice Agent: `wss://agents.assemblyai.com/v1/ws`, US, `audio/pcmu` без транскодинга (мост = relay base64)
- `.env.example` — локальные тесты, `.env` — прод (прод-переменные заданы в Railway напрямую)

## Railway (аккаунт mashtgit, проект callmax)
- Project: `0fe2509b-120a-4bae-8077-62c9633772e4`
- Environments: `callmax env` = `97eb5aff-1e44-435b-85fc-2ede1f315175` (рабочая), `production` = `c10009db-3585-4a51-8cae-08d17b14f1f8` (пуст, для старого проекта)
- Postgres: `004e9d4d-22d7-4fc2-87dc-2bb93dbebc9b` (в callmax env, US East, postgres-ssl:18)
- backend: `7f10a1cc-c600-4a44-a1e3-9ba923335aba`, URL `https://backend-callmax-env.up.railway.app`, домен id `0c8d65ba-19af-4d1b-a230-c1d134066d41`
- Лишний сервис `assemblyAiProject` (создан UI пользователя): `1eb38e4c-f8f9-48b3-870e-71b122d05601` — под удаление
- Free-план: лимит ~2 сервиса; duplicate backend в production удалён из-за "Free plan resource provision limit exceeded"

## Deploy (backend)
- ✅ Деплой SUCCESS: `9b03f847-d89b-478f-b8a7-b07a708ccd76` (верификация фикса P3008, 2026-08-18)
- preDeployCommand = `["npx prisma migrate deploy"]` (применяется при каждом деплое) — чистый вариант, без resolve
- Smoke: `/auth/me` → 401 (нет сессии), `/auth/google` → 302 → accounts.google.com
- **Авто-деплой из GitHub работает** (rootDirectory=backend, builder RAILPACK). P3008 починен — следующий push с изменением `backend/` задеплоит автоматически. Коммиты, не трогающие `backend/`, Railway игнорирует (path-фильтр).

## Критические фиксы этой сессии (НЕ повторять)
1. **DATABASE_URL** — заливать через reference `${{ Postgres.DATABASE_URL }}` (CLI-копирование искажает: добавляет перенос строки)
2. **migration.sql был UTF-16** (PowerShell записал null-байты каждый 2-й байт) → PostgreSQL "string contains embedded null". Всегда проверять: `[IO.File]::ReadAllBytes` — null-байты = UTF-16, переписать в UTF-8 без BOM. Закоммичено `4bd6cd7`.
3. **P3008 (checksum рассинхрон / дубликаты строк миграции)** — симптомы: упавший деплой GitHub с "already recorded as applied"; в `_prisma_migrations` НЕСКОЛЬКО строк с одним migration_name (finished_at=NULL от упавших деплоев + одна применённая). **Фикс:** удалить NULL-строки: `DELETE FROM "_prisma_migrations" WHERE "migration_name"='...' AND "finished_at" IS NULL` (через TCP-прокси Railway + `@prisma/client`, docker/psql локально недоступен). После чистки migrate deploy идемпотентен.
4. **P3009 (failed migration блокирует)** → `npx prisma migrate resolve --rolled-back <name>` затем migrate deploy
5. **TCP-прокси Railway** — для доступа к БД снаружи: `railway tcp-proxy` / MCP; ОБЯЗАТЕЛЬНО удалять после использования (public endpoint)

## Variables backend (callmax env)
- PORT=3000, DATABASE_URL=`${{ Postgres.DATABASE_URL }}` (внутренний postgres.railway.internal)
- SESSION_SECRET, SESSION_TTL_SECONDS=604800
- **FRONTEND_URL=http://localhost:5173** — ЗАГЛУШКА, обновить после деплоя фронта
- GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET (засветился в логах — рекомендована ротация)
- GOOGLE_REDIRECT_URI=`https://backend-callmax-env.up.railway.app/auth/google/callback`
- AAI_ENDPOINT_HOST=agents.assemblyai.com

## Google Console
-  в Authorized redirect URIs Пользователь - добавил:
- `https://backend-callmax-env.up.railway.app/auth`
- `https://backend-callmax-env.up.railway.app/auth/google/callback`

## GitHub
- repo: `https://github.com/mashtgit/assemblyAiProject.git`, ветка `main`, HEAD `85d68a8`
- Коммиты: 6eef322, 54d094d, 6456076, 05523ee, e684023, 4bd6cd7, 37de2e2, 49c31b4, 1e2ed46, **85d68a8**
- **АВТО-ДЕПЛОЙ РАБОТАЕТ на обеих платформах** (2026-08-18, после фикса P3008):
  - Backend: Railway GitHub App (repo mashtgit/assemblyAiProject, rootDirectory=backend, RAILPACK, 9 переменных). Push в `backend/` → деплой автоматически.
  - Frontend: Cloudflare Pages git-интеграция (project `callmax`, production_branch=main, root_dir=frontend, build `npm run build`, destination `dist`, VITE_API_URL в env проекта). Каждый push → автосборка. Проверено: `85d68a8` → деплой `f37c4aaa` success.
  - CI-видимость: `.github/workflows/ci.yml` (backend build+tests, frontend build). Actions запускается на push/PR. Проверить статус: вкладка Actions на GitHub (репо приватное, gh CLI НЕ установлен — статусы через API без токена не читаются).
- CLI: `railway api` GraphQL; `githubRepos` → Not Authorized (нужен вход Railway через GitHub OAuth); CLI-обёртка = .ps1, реальный файл `C:\Users\gel\AppData\Roaming\npm\node_modules\@railway\cli\bin\railway.js`

## Frontend — АВТО-ДЕПЛОЙ ИЗ GITHUB ✅
- **URL:** https://callmax.pages.dev (Cloudflare Pages, проект `callmax`, аккаунт Mashtmsc@gmail.com / d69d2bdfb016dd3e88c9d265e2d65b3a)
- **Git-интеграция настроена и работает** — ручной wrangler больше НЕ нужен: push в main → автоматическая сборка и деплой.
- **ВАЖНО: сборка с правильным VITE_API_URL** — задан в env проекта Pages (`https://backend-callmax-env.up.railway.app`), НЕ полагаться на локальный `frontend/.env` (он есть локально, в .gitignore). Симптом отсутствия: «Войти» ведёт на относительный /auth/google → попадание на главную. Случилось 2026-08-17: коммит `37de2e2`, починен деплоем `f6329404`.
- Лендинг, /login, /docs, дашборд-роуты — работают
- CORS: FRONTEND_URL на Railway = https://callmax.pages.dev (обновлено, ACAO отдаётся корректно)

## Google OAuth — ЗАВЕРШЁН ✅ (полный цикл подтверждён пользователем)
- Вход в дашборд работает: login → Google → callback → upsert User → cookie → /dashboard
## Graphify — настроен для ЭТОГО проекта ✅ (2026-08-18)
- Граф: `graphify-out/graph.json` — 229 узлов, 303 ребра, 17 сообществ (AST, 0 токенов LLM). Построен: `graphify extract . --code-only` (dist/node_modules пропускаются автоматически)
- Сообщества названы заглушками "Community N" (для нейминга нужен LLM-бэкенд: `uv tool install "graphifyy[openai]" --force` + OPENAI_API_KEY; тогда `graphify label .`)
- Глобальный граф: `graphify global add graphify-out/graph.json --as callmax` → `~/.graphify/global-graph.json` (там же grok-phone-agent: 223 узла)
- **Проектный конфиг** `.opencode/opencode.json`: плагин `.opencode/plugins/graphify.js` (напоминание перед bash) + MCP `graphify-mcp` → указывает на граф ПРОЕКТА (глобальный конфиг `~/.config/opencode/opencode.json` оставлен на global-graph.json)
- AGENTS.md — добавлена секция "## graphify" (правила: query вместо grep, `graphify update .` после изменений кода)
- `.gitignore` — добавлено `graphify-out/` (генерируемое)
- **Обновление после изменений кода:** `graphify update .` (AST-only, бесплатно). Проверка свежести: GRAPH_REPORT.md показывает commit.
- Смоук-тест: `graphify query "how does google auth login work"` — отвечает.
- **Требуется перезапуск opencode**, чтобы подхватились плагин и MCP проекта.

## Сессия 2026-08-23 — локальный запуск dev/prod без Docker/WSL (завершена)

### Цель
Починить `npm run dev` для фронта и бэка с чётким разделением dev/prod, чтобы не засорять production-ready код (деплоится в Railway/Pages). Docker/WSL отсутствуют.

### Что починено
1. **Frontend Vite proxy (dev-only):** `vite.config.ts` — был `proxy /api` с rewrite, но `api.ts` зовёт `/auth/*` → 404. Заменён на `/auth → localhost:3000` + `/api` с rewrite для совместимости. Proxy работает только при `vite dev`, в `vite build` не попадает.
2. **Frontend env:** создан `frontend/.env.example` с секциями DEV (`VITE_API_URL=""` → proxy) / PROD (Cloudflare Pages), `frontend/.env` переключён на `VITE_API_URL=""` (был прод URL). `.env` — gitignored, прод — только в dashboard Pages.
3. **Backend env:** `backend/.env.example` и `backend/.env` разделены на DEV/PROD. `SESSION_SECRET` сгенерирован `73f032...c59c` (был placeholder). Убраны `RAILWAY_TOKEN` из backend/.env (остались в корне).
4. **DATABASE_URL без Docker:** создан публичный TCP proxy `Postgres` → `altaria.proxy.rlwy.net:52182` (`railway tcp-proxy create --service Postgres --port 5432`). `backend/.env` теперь `DATABASE_URL=postgresql://postgres:***@altaria.proxy.rlwy.net:52182/railway` — работает `npx prisma migrate dev` / `npm run dev` без `railway run`. Прод остаётся `${{ Postgres.DATABASE_URL }}` (postgres.railway.internal). Proxy ACTIVE, `migrate status` → up to date.
5. **README:** секция «Локальная разработка» переписана — таблица DEV vs PROD, команды `cd backend; npx prisma migrate dev` / `npm run dev` (важно из папки backend, иначе P1001 / Could not find schema), фронт `cd frontend; npm run dev`. Добавлены комменты про `railway tcp-proxy list`.

### Критические фиксы (прод отдельно)
6. **Cookie SameSite (2026-08-23):** `backend/src/routes/auth.routes.ts` — было `sameSite: "none"` всегда → на `http://localhost` хром блокирует `None` без `Secure` → `/auth/me` 401 → редирект на `/login`. Поправлено: `isSecure = frontendUrl.startsWith("https://") ? "none":"lax"` + `secure: isSecure`. Прод (`https`) остался `None+Secure`, локаль `Lax`. `tsc` ок, dev --watch перезагружает.
7. **Auth flash на проде (2026-08-23):** `https://callmax.pages.dev` при обновлении моргал `Dashboard → Войти → Dashboard`. Причина: `PublicLayout`/`Home` делали `authed = status==="authenticated"` → пока `loading` показывали "Войти". Поправлено: `isLoading` → скелетон `animate-pulse` вместо кнопки пока `loading`. `frontend` build 260kB ok.

### Проверено
- `npm --prefix backend test` → 10 passed
- `tsc` backend/frontend → 0
- `vite build` → 1676 модулей
- `npx prisma migrate status` (via proxy) → up to date
- Локальный логин через Google → работает, logout иконка есть в `DashboardLayout` (маленькая, внизу сайдбара)
- Прод `callmax.pages.dev` auth работает, но flash остался до деплоя фикса (отложено)

### Осталось / следующая сессия (на 23.08)
- Задеплоить фикс flash на Pages (push `PublicLayout`/`Home`), проверить отсутствие моргания на проде
- Проверить logout на проде, ротация `GOOGLE_CLIENT_SECRET` (засветился ранее)
- Следующая веха: Twilio Connect OAuth + номер + первый звонок через AssemblyAI Voice Agent (без Docker/WSL — учесть proxy подход)

## Сессия 2026-08-24 — прод деплой + фикс видимости «Войти»/«Выйти» (завершена)

### Цель
Закрыть незакоммиченные фиксы локального запуска (23.08) и починить прод-видимость кнопок `Войти` / `Выйти` после репорта `Войти не отображается`.

### Что сделано
1. **Закоммичено и запушено `d223156` (13 файлов, `faq.txt→FAQ.md`):**
   - `frontend/vite.config.ts` — `proxy /auth → localhost:3000` (dev-only) + `/api` compat, `frontend/.env.example` `VITE_API_URL=` для proxy
   - `backend/.env.example` — split DEV (`altaria.proxy.rlwy.net:52182` placeholder) / PROD (`${{ Postgres.DATABASE_URL }}` reference)
   - `backend/src/routes/auth.routes.ts` — `sameSite: isSecure ? none:lax` (чинит локальный 401 на http, прод остаётся None+Secure)
   - `PublicLayout/Home` — скелетоны `animate-pulse aria-hidden` вместо flash `Dashboard→Войти`
   - `docs/agents/*` + `FAQ.md` + `.gitignore/AGENTS.md`
   - Проверено: `backend build` prisma+tsc ok, `frontend vite build` 1676 модулей 260kB, `vitest 10 passed`, `curl /auth/google 302`, `/auth/me 401→200`.

2. **Прод деплой 24.08 — Railway затык и ручной фикс:**
   - `git push d223156` → Cloudflare Pages `e41604f3` SUCCESS (автоматом, 36 мин)
   - Railway `backend` НЕ задеплоился (остался `9b03f847 18.08`), а лишний сервис `assemblyAiProject` (`1eb38e4c`, rootDirectory пусто, 0 vars) перехватил webhook и упал `9ed77441 FAILED` — free-план лимит 2 сервиса, дубликат жрёт квоту.
   - Ручной деплой: `railway up --service backend --detach` → `07009ede BUILDING→SUCCESS` (bbdcf5e6), затем `78de509` (фикс logout) → `3dac4b81 SUCCESS` (e9eff23), Pages `bafa8e02 78de509` 42s ago — оба на одном коммите.

3. **Фикс видимости `Войти` / `Выйти` (`78de509`):**
   - Диагностика Playwright на проде: аноним → `header nav = Войти + Начать бесплатно` (visible:true), `GET /auth/me 401` — норма; залогинен (`arrlekinno@gmail.com`) → `header = Документация | email | Dashboard | [logout-icon]`, `dashboard aside` = `zanza rone + email + [Выйти]` — но logout был `icon 4x4 slate-400` без текста, почти невидим.
   - `PublicLayout.tsx` — добавлен `LogOut` + `logout` из `useAuth`: при `authed` теперь `email + Dashboard + <button aria-label="Выйти" class="p-2 hover:bg-slate-100"><LogOut/></button>` (раньше только Dashboard).
   - `DashboardLayout.tsx` — кнопка стала prominent: `flex gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/10 hover:bg-white/10 text-slate-300 hover:text-white text-sm` + `<span>Выйти</span>` (было `icon only`).
   - Проверено Playwright: клик `aside [aria-label="Выйти"]` → `POST /auth/logout 204` → `status anonymous` → `Navigate /login` → `header = Войти` — флоу работает, cookie `httpOnly` чистится с теми же `sameSite` опциями.

### Проверено на проде (Playwright + curl)
- `https://callmax.pages.dev` аноним → `Войти` + `Начать бесплатно` visible
- `https://callmax.pages.dev` залогинен → `Dashboard` + `email` + `logout` в шапке и в сайдбаре (`Выйти` с текстом)
- `https://callmax.pages.dev/dashboard` аноним → `Загрузка…` → 401 → редирект `/login` (RequireAuth), залогинен → `Обзор 0 кампаний` + пользователь внизу
- `curl -i /auth/google` → `302` `ACAO: https://callmax.pages.dev`, `/auth/me` anonymous 401, authenticated 200
- `wrangler pages deployment list` → `bafa8e02 78de509` PROD, `railway deployments` → `3dac4b81 SUCCESS`

### Осталось
- Удалить лишний сервис `assemblyAiProject` в Railway Dashboard (Settings → Delete) — после этого `git push` с `backend/` снова будет автодеплоить `backend` без `railway up` (сейчас ручной обход). Free-план 2 сервиса: останется `backend + Postgres`.
- Ротация `GOOGLE_CLIENT_SECRET` (засветился в логах ранее) — по желанию
- Следующая веха: Twilio Connect OAuth + номер + первый звонок `wss://agents.assemblyai.com/v1/ws` `audio/pcmu` (без транскодинга, relay base64, `Bearer` только для Voice Agent)

### Критические фиксы (не повторять)
- `DATABASE_URL` reference `${{ Postgres.DATABASE_URL }}` только через Railway dashboard (CLI добавляет `\n`)
- `migration.sql` UTF-8 без BOM (PowerShell `Set-Content` пишет UTF-16 с null-байтами)
- `P3008` — дубликаты в `_prisma_migrations` (`finished_at IS NULL`) чистить `DELETE ... WHERE finished_at IS NULL`
- Два сервиса на один репо → webhook уходит в лишний (без `rootDirectory`) — удалять дубликат, иначе автодеплой `backend` не срабатывает

## Сессия 2026-08-26 — звонки этап 1: каркас Media Streams + план (завершена)

### Цель
Согласовать механику звонков (Media Streams, не SIP) и подготовить план каркаса: UI мок без логики + схема БД. Реализация перенесена на следующий сеанс.

### Что решено (подтверждено пользователем)
- **Транспорт: Media Streams** (`Twilio POST /twiml -> <Connect><Stream url=wss://.../media-stream> -> WS -> AssemblyAI WS audio/pcmu 8kHz base64 relay`), не SIP trunk (`sip:sip.assemblyai.com`). Значит fallback `busy -> <Dial>` делаем в `POST /twiml` (шара верная). SIP отложен.
- **Номера:** пользователь добавляет номера из **своего** Twilio аккаунта (SaaS не покупает). В `/dashboard/numbers` — `textarea` N номеров за раз (по одному E.164 в строке) + `TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN` **один раз** на все номера, шифруем (`authTokenEnc` + `last4`), валидируем `GET api.twilio.com/2010-04-01/Accounts/{SID}/IncomingPhoneNumbers?PhoneNumber=`.
- **Models — отдельный раздел** `/dashboard/models` между Numbers и Inbound (не внизу Numbers). Поля: `name, model ID, base_url, apiKey`. `apiKey write-only` — в `GET` отдаём `hasKey+last4`, при `PUT` если поле пустое — шлём старый расшифрованный ключ заново (иначе `PUT /v1/agents/{id}` сотрёт `llm` целиком, т.к. `llm` заменяется полностью).
- **Inbound (`/dashboard/inbound`, переименован из `campaigns`):** `create agent` открывает горизонтальную строку: `agent name, greeting (точные слова для TTS), system prompt, voice (16 из GET /v1/voices), LLM (grouped: default managed первым + gateway 30 из available-models.md + your models из /models + add your llm model -> /models), default number (select из PhoneNumber), reserve number (select), maxConcurrentCalls (default 1), fallbackStrategy (forward | agent_pool | queue | voicemail — этап 1 только forward активен), call record (checkbox)`. Кнопки `Save (draft)` + `Start/Publish (POST /v1/agents + PUT phone-numbers/{number}/agent)` — на этапе 1 обе `disabled` но место заложено.
- **Outbound — этап 2:** `agent name, system prompt, greeting, voice, LLM, targets (textarea + Upload CSV), callerId (select), Save/Start`. На этапе 1 — заглушка `/dashboard/outbound`.
- **Запись:** `session-history.md` — `GET /v1/sessions/{id}` → `artifacts: audio (OGG/Opus stereo left=user right=agent, 24000 Hz) + timeline + metadata`, URL pre-signed без `Authorization`, протухает — хранить `session_id`, скачать `audio.ogg` и лить в R2/Volume, `ffmpeg -i recording.ogg recording.m4a` для Safari. Чекбокс `call record` = `Agent.callRecord`, `Call {assemblySessionId, audioUrlTransient, recordingR2Key, timelineJson}`.
- **Busy -> reserve:** Twilio номер не становится busy сам — SaaS считает `activeCalls >= maxConcurrentCalls` по агенту (`SELECT count(*) FROM Call WHERE agentId=? AND status='in-progress'` или Redis `INCR phone:{number}`) и в `POST /incoming-call` решает `<Connect><Stream>` vs `<Dial>+reserve`. Проверка по агенту/workspace, не по номеру (шара). Идея очереди `Max concurrent calls / When busy: Forward | Agent Pool | Queue | Voicemail | Callback | Reject` заложена как `fallbackStrategy`.
- **Renames:** `Кампании -> Inbound`, `/dashboard/campaigns -> /dashboard/inbound` (+ редирект), файл `Campaigns.tsx -> Inbound.tsx`, кнопка `Новая кампания -> create agent`.

### Что сделано в этой сессии
- Созданы планы: `.opencode/plans/2026-08-26_120000-zvonki-stage1-skeleton.md` (первый черновик) и `2026-08-26_150000-media-streams-stage1-inbound-models.md` (финальный, с Media Streams + всеми уточнениями) — пользователь подтвердил второй.
- Добавлен `.gitignore: backend/voice-agent-example/` (reference, не часть приложения) — пропал из `git status`.
- `graphify update .` — 362 nodes, 423 edges, 23 communities (бэкап 2026-08-26/). 3 json + tree_sitter_sql warnings — не критичны.
- Доки изучены: `available-models.md` (30 gateway моделей, default = managed `llm:[]`), `connect-your-own-llm.md` (`llm [{base_url, model, api_key}]` write-only, `PUT` заменяет целиком, `llm:[]` = managed), `create-agent.md` / `manage-agents.md`, `session-history.md`, `voices.md` (16 голосов), `connect-to-twilio.md` (SIP vs Media Streams).

### Осталось / следующий сеанс — ✅ Этап 1 + Этап 2 РЕАЛИЗОВАНЫ 27-28.08 (см. сессию 2026-08-27/28 ниже)
- ✅ **Этап 1 РЕАЛИЗОВАН** (commit `493902e`, 27.08): 5 Prisma-моделей (`TwilioAccount, PhoneNumber, ExternalLlmModel, Agent, Call`) + миграция `add_stage1_media_streams` (через `altaria.proxy.rlwy.net:52182`); фронт — `Numbers(textarea) + Models + Inbound(горизонтальная строка) + Outbound stub` + редирект `campaigns->inbound`. Кнопки Save/Publish изначально disabled (каркас).
- ✅ **Этап 2 РЕАЛИЗОВАН** (commit `d52f544`, 27.08): backend CRUD + AssemblyAI Voice Agent bridge (Media Streams). Из плана Этапа 2 **НЕ сделано**: скачка записей из `GET /v1/sessions` в R2 (поля `audioUrlTransient/recordingR2Key/timelineJson` в `Call` есть, но ничем не заполняются — см. frontier ниже).

## Сессия 2026-09-06 (вечер) — WS-фикс задеплоен + скрипты диагностики AssemblyAI

### WS-правки задеплоены (commit `a027bf9`)
- Автодеплой Railway не срабатывал: **Railway GitHub App потерял доступ к репо** (вероятно, слетел при удалении дубль-сервиса). Пользователь переподключил repo → деплой `dc907688` SUCCESS = `a027bf9` (проверено через GraphQL API Railway: `deployment(id){meta{commitHash}}`).
- GraphQL Railway: работает через `~/.railway/config.json` → `user.accessToken` → `https://backboard.railway.app/graphql/v2` (node-скриптом; `railway api` из PS 5.1 ломает кавычки; `projects` требует GitHub-OAuth вход, точечные запросы по ID работают).
- MCP Railway умер в конце сессии (token expired) — CLI (`railway whoami`) живёт отдельно, работает.
- Смоук: `/auth/me` 401 ок. `graphify update .` → 407 узлов, 547 рёбер.

### Скрипты диагностики AssemblyAI (в `scripts/`, НЕ закоммичены)
- `list-aai-agents.mjs` — `GET /v1/agents` + кросс-чек с БД (`Agent.assemblyAgentId`): живые/удалённые remote-агенты, MISSING REMOTE у БД-строк, remote-сироты без БД-строк. Ключ: env или `backend/.env`. Prisma через `createRequire('../backend/package.json')` (нет root package.json, ESM не читает NODE_PATH).
- `list-agent-sessions.mjs <agentName> [limit]` — имя агента → БД → `assemblyAgentId` → `GET /v1/sessions?agent_id=...`: таблица сессий (id, время, длительность, статус, close_reason).
- **Фидбек в AssemblyAI docs отправлен:** дока list-agents врёт — пишет `items:[]`, реально API возвращает `{agents:[...], has_more, response_metadata.next_cursor}`. Скрипт читает `agents ?? items`.
- Deps-паттерн для обоих: `createRequire(new URL('../backend/package.json', import.meta.url))`.

### Реальное состояние аккаунта AssemblyAI (2026-09-06)
- 3 remote-агента: `alexandra` (`539cdd58-...`, опубликован 06.09 17:14, синк с БД ОК), `agent6` (`3737cfae-...`), `agent5` (`aed3037c-...`) — **два последних сироты (нет строк в БД), кандидаты на удаление**.
- Сессии: звонок пользователя 06.09 17:31 → `sess_6fcf...`, 11.4s, completed (client_end), agent=alexandra — **мост Twilio↔AAI работает end-to-end**.
- Voice Agent WS-мост: `session.update {agent_id}` — подтверждено рабочим на проде.

### Осталось
- **Закоммитить `scripts/` (2 файла) + удалить сирот agent5/agent6 из AssemblyAI** (незакрытые хвосты этой сессии)
- Записи звонков → R2: `GET /v1/sessions/{id}` → artifacts (audio OGG pre-signed URL ~TTL, timeline JSON, metadata) — поля `audioUrlTransient/recordingR2Key/timelineJson` в `Call` не заполняются. Скрипт-основа уже есть (`list-agent-sessions.mjs` показывает session id).
- GOOGLE_CLIENT_SECRET — не ротирован (пользователь сделает сам)
- MCP Railway: перезапустить/перелогинить (token expired)

## Сессия 2026-09-06 (утро) — SESSION_SECRET на проде + проверка старых хвостов
- **assemblyAiProject дубль-сервис:** уже удалён пользователем ранее — в проекте `callmax` только `Postgres` + `backend`. Хвост закрыт.
- **GOOGLE_CLIENT_SECRET НЕ ротирован** — тот же `GOCSPX-...` на проде Railway и в `backend/.env`. Пользователь сделает сам позже. Git-история чиста (секрет только в gitignored `.env`).
- **SESSION_SECRET ротирован ✅:** на проде был плейсхолдер `generate-me-with-openssl-rand-hex-32`. Сгенерирован 64-hex через `RNGCryptoServiceProvider` (PS 5.1: `RandomNumberGenerator::Fill` и `::Create` не работают — использовать `New-Object System.Security.Cryptography.RNGCryptoServiceProvider`). Установлен через Railway MCP → редеплой SUCCESS (15:47 UTC), смоук `/auth/me` 401 ок. Все сесси инвалидированы (перелогин один раз).
- Хвосты: GOOGLE_CLIENT_SECRET (юзер), ASSEMBLYAI_API_KEY тоже засветился в чате (ротация по желанию).

## Сессия 2026-09-04 — CORS + дашборд-баги + EN (завершена, commit `211cd37`)
- **CORS резал все мутации на проде:** дефолт `@fastify/cors@11` = `GET,HEAD,POST` — `DELETE`/`PUT` падали на preflight (`callmax.pages.dev → backend-callmax-env`). Фикс: явные `methods` в `backend/src/server.ts`. Проверено `app.inject` (204 + ACAM с DELETE).
- **Numbers:** SID префиллится из сохранённого аккаунта (обновление только токена разблокирует Save); `load()` на `allSettled` (один упавший GET не прячет второй список); `Deleting...` на кнопке.
- **Inbound edit:** PUT-код был верен; добавлен показ `warning` (БД сохранена, синк в AssemblyAI упал).
- **Дашборд RU→EN** (layout + Numbers/Inbound/Models/Overview/Outbound/Analytics/Settings; лендинг/Login/доки остались RU).
- Проверено: `vite build` ok, `vitest` 10/10. Push `211cd37` → Pages пересоберётся сам; Railway должен задеплоить бэк (если нет — `railway up --service backend`, дубль `assemblyAiProject` перехватывает webhook).
### Осталось (актуально на 06.09)
- ~~Удалить лишний сервис `assemblyAiProject`~~ ✅ уже удалён пользователем
- **GOOGLE_CLIENT_SECRET** — не ротирован (тот же на проде и локально), пользователь сделает сам; `ASSEMBLYAI_API_KEY` тоже засвечен — по желанию
- НЕ закоммичено: `twilioMedia.routes.ts` (WS-правки), `tsconfig.app.tsbuildinfo`
- Скачка записей `GET /v1/sessions` → R2 (поля `audioUrlTransient/recordingR2Key/timelineJson` в `Call` не заполняются)

## Сессия 2026-09-07 — Twilio auto webhooks (VoiceUrl + StatusCallback + CallerNameLookup)

### Цель
Убрать ручную настройку webhook'ов в Twilio Console. Пользователь вводит SID/Token + номера → бэкенд сам выставляет `VoiceUrl`, `StatusCallback`, `VoiceCallerIdLookup` на каждом номере через Twilio REST API.

### Что реализовано (все 10 шагов плана `.opencode/plans/2026-09-07_120000-twilio-auto-webhooks.md`)

**Backend:**
1. **Prisma**: `PhoneNumber.callerNameLookup Boolean @default(false)` — миграция `20260907124649_add_caller_name_lookup` применена.
2. **`backend/src/config.ts`**: добавлен `twilioApiBase` (default `https://api.twilio.com`).
3. **`backend/src/twilio/client.ts`**: тонкий REST-клиент (fetch + Basic auth `sid:token`) — `findIncomingPhoneNumber` (GET by E.164) + `updateIncomingPhoneNumber` (POST form-urlencoded `VoiceUrl`, `StatusCallback`, `VoiceCallerIdLookup`). `TwilioApiError` с кодом/сообщением.
4. **`backend/src/twilio/webhooks.ts`**: хелперы `buildVoiceUrl`, `buildStatusUrl`, `isOurWebhook`, `isForeignWebhook`.
5. **`backend/src/routes/twilio.routes.ts`**:
   - `POST /api/phone-numbers` — переработан: `GET IncomingPhoneNumbers?PhoneNumber=...` → если чужой VoiceUrl → `foreign_webhook` (409), если наш/пустой → `updateIncomingPhoneNumber` + save `twilioSid` + `callerNameLookup`. 207 multi-status для батчей. Пауза 50ms между запросами (avoid 429).
   - `POST /:id/reconfigure` — для существующих номеров без `twilioSid` или без наших webhook'ов. 409 если чужой.
   - `POST /:id/override` — force-перезапись чужого webhook (после UI-подтверждения).
   - `PUT /:id` — toggle `callerNameLookup` + sync в Twilio.
   - `GET /api/phone-numbers` — отдаёт `callerNameLookup` + `twilioSid` (UI сам решает про badge).
6. **`.env.example`**: добавлен комментированный `TWILIO_API_BASE`.

**Frontend:**
7. **`frontend/src/lib/api.ts`**: `addPhoneNumbers(phoneNumbers, callerNameLookup?)`, `reconfigurePhoneNumber(id)`, `overridePhoneNumber(id)`, `updatePhoneNumber(id, { callerNameLookup, friendlyName })`. Типы обновлены.
8. **`frontend/src/theme/button/Button.tsx`**: добавлен `loading?: boolean` prop + спиннер.
9. **`frontend/src/pages/dashboard/Numbers.tsx`**:
   - Булк-форма: чекбокс **Caller Name Lookup** (CNAM).
   - Таблица: колонка **Caller Name Lookup** (чекбокс per-row, debounced PUT).
   - Колонка **Webhook**: если нет `twilioSid` → badge «Not configured» + кнопка «Configure now» (`reconfigure`); если 409 → баннер с URL + кнопка «Override».
   - Кнопка Delete использует `loading` спиннер.
10. **README.md**: добавлена секция «Twilio Phone Numbers — автонастройка webhooks», обновлён статус.

**Верификация:**
- `backend: npm run build` — OK (prisma generate + tsc)
- `frontend: npm run build` — OK (tsc + vite build, 288 kB gzip 88 kB)

### Открытые вопросы / follow-up (ponytail: deferred)
- **Тесты**: `// ponytail: tests deferred — add vitest fetch-mock suite when first caller hits a real edge case`. Спека в плане.
- **CNAM на Twilio**: если у юзера нет подключённого CNAM Lookup add-on, Twilio может вернуть ошибку/проигнорировать флаг. Проверить живым тестом; UX: если `update` упал именно на `VoiceCallerIdLookup=true` → ставим voice/status, флаг сохраняем локально, UI «Caller Name Lookup not provisioned in your Twilio account».
- **Backfill**: кнопка в UI (не silent auto-fix). Если >50% номеров «не настроены» — добавить миграционный скрипт.
- **EU region** (`api.eu.twilio.com`) — отложено.
- **Twilio Connect OAuth / subaccounts** — out of scope (one-account-per-user остаётся).