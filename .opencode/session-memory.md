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
## Осталось
1. Проверить logout на проде (кнопка в дашборде)
2. Проверить первый GitHub→Railway деплой после фикса P3008 (следующий push с изменением `backend/`); статус CI — вкладка Actions на GitHub
3. GOOGLE_CLIENT_SECRET засветился в логах — ротация при желании
4. gh CLI не установлен — при желании поставить для автоматической проверки статусов Actions/деплоев
5. **Следующая большая веха: подключение Twilio (Connect OAuth) + номер + первый звонок через AssemblyAI Voice Agent**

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

## Прочее (вне CallMax)
- **opencode plan mode** — ошибка "System message must be at the beginning" (Qwen plan-агента, tokenrouter/qwen3.8-max-free) была вызвана ponytail-плагином: `output.system.push()` создавал второе system-сообщение. Плагин ЗАПАТЧЕН вручную (мержить в `output.system[0]`): `C:\Users\gel\.cache\opencode\packages\@dietrichgebert\ponytail@latest\node_modules\@dietrichgebert\ponytail\.opencode\plugins\ponytail.mjs`. Патч живёт в node_modules-кэше — **слетит при обновлении плагина**. Требуется перезапуск opencode (плагины грузятся при старте).
- **graphify** — установлен глобально (скилл `~/.config/opencode/skills/graphify`, CLI/MCP `~/.local/bin/graphify*.exe`, глобальный граф `~/.graphify/global-graph.json`), в grok-phone-agent (`.opencode/plugins/graphify.js`, `.opencode/skills/graphify`) И в ЭТОМ проекте (см. секцию выше). Чтение файлов grok-phone-agent требует отдельного разрешения пользователя (ранее отклонено).

## Сессия 2026-08-18 (консультация: Twilio Connect + запись + статистика) — зафиксировано
- **Twilio Connect: в текущей модели только ДВА права** (проверено по docs.twilio.com/docs/iam/connect, dateModified 2026-08-13). Гранулярные scopes (get:calls и т.п.) ушли. Права: `post-all` (Charge account for usage) и `get-all` (Read all account data). Ставятся на Connect App целиком; смена → повторная авторизация пользователя. Нужен Deauthorize URL (серверный запрос при отзыве). Пользователь обязан быть на платном аккаунте; вы получаете AccountSid СУБАККАУНТА под приложение.
- **Рекомендация для CallMax:** `post-all` — обязательно (исходящие POST /Calls, покупка номера, настройка webhook); `get-all` — опционально (только если тянуть логи/записи/usage API вместо вебхуков). Для входящих `post-all` не нужен (вебхук номера → TwiML), но номер купить = `post-all`.
- **Запись звонков:** в нашем стеке (Voice Agent API) запись даёт AssemblyAI — `GET /v1/sessions/{id}` → артефакт `audio` (OGG/Opus, стерео left=пользователь, right=агент). Это предпочтительный путь (0 запросов к Twilio). Альтернативы: Twilio `<Record>`/`record="record-from-answer"` (скачивание требует `get-all`) или Media Streams (свой файл; см. TWILIO_MEDIA_STREAMS.md).
- **Статистика звонков — без API-запросов к аккаунту клиента:** весь lifecycle уже идёт через наш бэкенд (входящий webhook, исходящий POST /Calls + StatusCallback initiated→ringing→in-progress→completed, Termination/session.ended сессии агента с длительностями). Пишем события в свою БД → агрегаты кодом. get-all нужен только для бэкфилла. Usage API Twilio не даёт разбивку по номерам — Twilio сам рекомендует свою копию данных.
- **Нужны новые Prisma-модели:** `TwilioAccount` (Connect субакаунты), `Campaign`, `Call` (события звонков).
- **Следующая сессия:** планирование вехи «Twilio Connect OAuth + номер + первый звонок через AssemblyAI Voice Agent» (отложено по просьбе пользователя). Стек напоминаю: Fastify/TS + Prisma backend, React/Vite frontend — НЕ переспрашивать.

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

## Сессия 2026-08-27/28 — звонки: Этап 1 + Этап 2 реализованы (verified 2026-08-28 build agent)

### Что реализовано (verified по коду + git log)
- **Этап 1 — `493902e` (27.08):** 5 Prisma-моделей (`TwilioAccount, PhoneNumber, ExternalLlmModel, Agent, Call`) + миграция `20260827053655_add_stage1_media_streams` (накатана через `altaria.proxy.rlwy.net:52182`). Фронт: `Numbers.tsx` (textarea N номеров + `TWILIO_ACCOUNT_SID/TOKEN` один раз), `Models.tsx` (LLM-модели CRUD, write-only key), `Inbound.tsx` (горизонтальная строка create agent), `Outbound.tsx` (stub), `Campaigns.tsx` (legacy → редирект на inbound). Кнопки Save/Publish изначально disabled.
- **Этап 2 — `d52f544` (27.08):** backend CRUD + AssemblyAI Voice Agent bridge (Media Streams). Реально работающий bridge, не каркас.
- **Миграции (все накатаны):** `init` → `add_stage1_media_streams` → `add_agent_published_config` (`20260827123908`) → `add_agent_max_duration` (`20260827133749`).

### Backend (verified файлы/эндпоинты)
- `routes/agents.routes.ts`: `GET/POST/PUT/DELETE /api/agents` + `POST /api/agents/:id/publish` (создаёт/обновляет агента в AssemblyAI через `assemblyai/client.ts`, хранит `assemblyAgentId` + `publishedConfig` JSON; `decrypt(external.apiKeyEnc)` при публикации custom LLM).
- `routes/twilio.routes.ts`: CRUD `/api/twilio-account` + `/api/phone-numbers` (шифрует `authTokenEnc`, валидирует E.164 через `GET api.twilio.com/.../IncomingPhoneNumbers`).
- `routes/twilioMedia.routes.ts`: `GET/POST /twilio/voice` (TwiML: `<Connect><Stream>` или `<Dial>` busy-fallback), `GET /media-stream` (WS bridge ↔ AssemblyAI agents WS, relay `audio/pcmu` base64), `GET /api/calls`. Debug: `/debug/twilio-hits`, `/debug/calls`.
- `routes/llmModels.routes.ts`: CRUD `/api/llm-models` (шифрует `apiKeyEnc`; `PUT` с пустым key → resend старого расшифрованного).
- `server.ts`: `/debug/requests` — **логирует ВСЕ POST** (глобальный hit-log, добавлен `d9b4056`) — DEBUG-артефакт.
- `assemblyai/client.ts`: обёртка AssemblyAI `/v1/agents` (токен `Bearer` — только для Voice Agent API).
- `utils/crypto.ts`: **AES-256-GCM + `SESSION_SECRET`** — шифрование `authTokenEnc`/`apiKeyEnc` РЕАЛЬНО работает (схема-комментарий «plain stage 1 / encrypted stage 2» в `schema.prisma` — **устарел, удалить**).

### Детали (fix-коммиты 27-28.08, verified по логу)
- `48ac6ff` `feat(inbound)`: `maxDurationSeconds` (60-10800) + generic `end_call` tool (auto hangup через bridge-таймер).
- `b32d7d2`: voice шлётся как `{voice_id}` объект в `/v1/agents`.
- `2a7cae6`: `pcmu` ставится при создании агента, не в `session.update`.
- `339ed10`: outbound test-call (lookup по `From`) — частично.
- `1092271`/`cc68c6a`/`13d479d`/`132e2bc`/`3979042`/`1acf7e9`/`dc92660`/`d9b4056`: webhook-логи, E.164 нормализация, GET+POST voice, trailing-slash, WS incoming log, глобальный POST-log — **отладочные**, убрать до прода.

### Frontier (что НЕ сделано — verify перед следующей сессией)
1. **Запись звонков не реализована:** нет `GET /v1/sessions` опроса, нет скачки `audio.ogg` в R2/Volume. Поля `Call.audioUrlTransient/recordingR2Key/timelineJson` пустуют. Самый большой оставшийся кусок Этапа 2.
2. ✅ **Debug-эндпоинты за-gate-ены** (2026-08-28, build agent): `server.ts` global POST-лог + `/debug/requests`, `twilioMedia` `/debug/twilio-hits`+`/debug/calls` — регистрируются только при `NODE_ENV !== "production"`. На проде (Railway `NODE_ENV=production`) не загружаются. `config.nodeEnv` добавлено в `config.ts`.
3. **fallbackStrategy:** активен только `forward`; `agent_pool`/`queue`/`voicemail` не реализованы (по плану — только forward на Этапе 1, но поле есть).
4. **Outbound:** фронт stub, бэкенд только test-call lookup. Полный outbound (targets CSV, callerId, Start) — следующая веха.
5. **Деплой voice-бэкенда:** коммиты 27-28.08 ещё НЕ подтверждены как задеплоенные в Railway — нужен `git push` (автодеплой `backend` после удаления лишнего сервиса `assemblyAiProject`) или `railway up`. Проверить статус.
6. **Ротация `GOOGLE_CLIENT_SECRET`** (засветился ранее) — по желанию.
7. ✅ **Схема-комментарии** `authTokenEnc`/`apiKeyEnc` поправлены (2026-08-28, build agent): AES-256-GCM via `utils/crypto.ts` (шифрование уже работает).

### Проверки (recommendations, выполнены 2026-08-28 build agent)
- `cd backend; npx prisma migrate status` (via proxy) → **4 миграции up to date** ✅
- `npm --prefix backend test` → **10 passed** ✅
- `npx tsc --noEmit` (backend) → **чисто** ✅
- `npm --prefix frontend run build` → **284 kB, success** ✅
- Debug-эндпоинты за-gate-ены (см. frontier 2) ✅
  - Схема-комментарии поправлены (см. frontier 7) ✅

## Сессия 2026-08-28 (build agent, продолжение) — диагностика звонка agent6 + /twilio/status + починка .mjs

### Контекст
Пользователь: входящий звонок на Twilio-номер `+14143386255` (агент `agent6`) воспроизвёл «роботизированный голос» вместо greeting агента. Прислал лог звонка SID `CA3b8a760a9ee3abd96534269e38a960bb` (From=To=+14143386255). Захотел понять: наш агент ответил или бот Twilio, и как получить больше логов.

### Диагноз (root cause)
- **Наш агент НЕ отвечал.** В БД `Call` нет строки с `twilioCallSid=CA3b8a760…` → webhook `/twilio/voice` этот вызов не обрабатывал (код ВСЕГДА создаёт строку, даже в ветке no-agent). «Робот» — дефолт Twilio, не наш агент.
- `agent6` полностью корректен: `status=active`, `assemblyAgentId=3737cfae-…` (опубликован ✅), `defaultNumber=+14143386255`, `voice=alba`, `llmMode=managed`. Тестовые звонки из `test_api_hit.mjs` (`CAtestFull123`, `CAf2f958…` и т.д., все с `agentId=agent6`) ЛЕЖАТ в БД → webhook + поиск агента работают, когда вызов доходит.
- Значит реальный входящий не дошёл до `/twilio/voice`. Причина: либо backend был недоступен (деплой) в момент звонка, либо это артефакт самозвонка из `test_api_hit.mjs` (From=To).
- **Проверено пользователем:** «A call comes in» в Twilio Console = `https://backend-callmax-env.up.railway.app/twilio/voice` (верно).

### Что сделано в этой сессии
1. **`backend/src/routes/twilioMedia.routes.ts` — добавлен `GET/POST /twilio/status`** (Twilio Status Callback). Логирует `callSid/CallStatus/from/to/duration` и на терминальных статусах (`completed/failed/busy/no-answer/canceled`) проставляет их в строку `Call` + `durationSeconds` (видно в `/dashboard` → Calls). Не трогает голосовой хендлер. `tsc` чисто.
2. **Зафиксировано в AGENTS/Twilio:** «Call status changes» НАДО ставить на `/twilio/status` (POST), НЕ на `/twilio/voice` (иначе status-callback попадёт в голосовой хендлер и создаст мусорные строки). «Primary handler fails» — можно пусто/дублировать, бесполезно для логов.
3. **Починка `.mjs`:**
   - `check_latest5.mjs` — переписан: теперь просто `prisma.call.findMany` (последние 10) с именем агента. Без расшифровки Twilio-токена (раньше ломался на импорте `.ts` + плейсхолдер-секрете).
   - `test_api_hit.mjs` — переписан: симулирует Twilio voice-webhook POST (`From/To=+14143386255`, `CallSid=TEST…`) в `BACKEND_URL` (default `http://localhost:3000`), затем поллит БД на созданную строку. Без Twilio-creds, без гейтнутых `/debug/*`. `node --check` ок на обоих.

### Коммит / деплой
- До этого в сессии (build agent) уже запушено: `6aced6c` (debug gating/config) + `62cca1e` (agent edit + delete с AssemblyAI remote cleanup) → `d9b4056..62cca1e main`. Cloudflare + Railway автодеплой.
- НОВЫЙ коммит (этот): `/twilio/status` + починка `.mjs` + этот session-memory. После push Railway задеплоит `/twilio/status` автоматом (path-фильтр backend/).

### Следующая сессия (продолжение проверки звонков)
- **Шаг 1:** пользователь ставит в Twilio Console «Call status changes» → `https://backend-callmax-env.up.railway.app/twilio/status` (HTTP POST).
- **Шаг 2:** перезвонить на `+14143386255` **с другого телефона** (не From=To). Ожидаем: агент `agent6` голосом `alba` отвечает greeting.
- **Шаг 3:** проверить `/dashboard` → Calls: строка с агентом `agent6`, статус от Twilio (completed/failed/busy/no-answer).
- **Если не работает:** смотреть Railway logs на `twilio voice incoming` / `twilio status callback` (но Railway MCP сейчас `Unauthorized` — пользователю надо ре-авторизовать `railway` CLI или смотреть в Railway Dashboard). Также убедиться, что `agent6` опубликован (assemblyAgentId задан) и номер привязан.
- `check_latest5.mjs` / `test_api_hit.mjs` — локальные диагностические скрипты (нужен `DATABASE_URL` + запущенный backend для `test_api_hit`).

### Заметки
- Railway MCP `Unauthorized` — нельзя читать Railway logs напрямую из агента.
- Twilio-токен в БД шифруется `SESSION_SECRET` прод-секретом; локально расшифровать нельзя (локальный `SESSION_SECRET` другой, нет `TWILIO_*` creds в `.env`).
- Режим: ponytail full + build mode активен. Debug-эндпоинты (`/debug/*`, global POST-log) за-gate-ены на `NODE_ENV!=="production"`.