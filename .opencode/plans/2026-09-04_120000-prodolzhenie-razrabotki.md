# План продолжения разработки — CallCenter AI (CallMax)

Дата: 2026-09-04
Тип: plan-mode, только чтение, без исполнения
Источник контекста: `README.md`, `.opencode/session-memory.md`, `backend/src/*`, `prisma/schema.prisma`, `frontend/src/App.tsx`, `TWILIO_MEDIA_STREAMS.md`, `FAQ.md`, git log/status

## 1. Goal

Подготовиться к продолжению разработки: зафиксировать особенности проекта (что нельзя сломать), текущее состояние (`main`, HEAD `613bb65`), грязное состояние рабочей копии и предложить следующий проверяемый шаг.

Пользовательский запрос: «погодтовса к продолжении разработке, вспомни особенности проекта» — трактуется как readiness-план, не реализация.

## 2. Current context / особенности проекта (не нарушать)

### 2.1 Что строим
Мультитенантный SaaS «колл-центр в коробке»: Google OAuth → Twilio номера из своего аккаунта → Inbound/Outbound агенты → AssemblyAI Voice Agent API → аналитика звонков. Монорепо `assemblyai/`:
- `backend/` — Fastify (Node/TS), Prisma ORM, PostgreSQL (Railway)
- `frontend/` — React 19, Vite, Tailwind v4, React Router v7, Cloudflare Pages проект `callmax` → `https://callmax.pages.dev`

### 2.2 Архитектура и ключевые потоки (зафиксированы)
1. **Auth**: `/login` → Google OAuth → `GET /auth/google/callback` → upsert `User` → httpOnly cookie → redirect `/dashboard`. Пароля нет. `RequireAuth` / `RequireAnonymous` guards.
2. **Voice (Media Streams, не SIP)**: `Twilio POST /twiml|/twilio/voice -> <Connect><Stream url=wss://.../media-stream?callId=&agentId=> -> WS -> AssemblyAI WS audio/pcmu 8kHz base64 relay`. SIP trunk `sip:sip.assemblyai.com` отложен.
3. **Мост `backend/src/routes/twilioMedia.routes.ts` — zero transcoding**: Twilio pcmu 8k ↔ AssemblyAI `audio/pcmu` 8k, прямой relay base64. `reply.audio.data` → Twilio `{event:media}`, Twilio `{event:media}` → AAI `{type:input.audio}`. Полевая асимметрия: input `audio`, output `data` — не перепутать.
4. **AssemblyAI Voice Agent**: `wss://{AAI_ENDPOINT_HOST}/v1/ws` (default `agents.assemblyai.com`, US). Auth **только** `Authorization: Bearer KEY` (исключение из общего правила «без Bearer»). Stored agent создаётся через `POST /v1/agents`, сессия — `session.update {agent_id}` после `open`, не ждать `session.ready` для update, но аудио слать только после `ready`. `input/output.format.encoding=audio/pcmu, sample_rate=8000` задаётся при `createAssemblyAgent`, не в `session.update`.
5. **LLM 3 режима (`Agent.llmMode`)**: `managed` → `llm:[]`; `gateway` → `[{base_url:https://llm-gateway.assemblyai.com/v1, model, api_key: ASSEMBLYAI_API_KEY}]`; `custom` → `[{base_url, model, api_key: decrypt(ExternalLlmModel.apiKeyEnc)}]`. `apiKey write-only`: в `GET` отдавать `hasKey+last4`, при `PUT` если пусто — досылать старый расшифрованный ключ, иначе `PUT /v1/agents/{id}` сотрёт `llm` целиком.
6. **Привязка звонка к агенту** в `handleTwilioVoice`: поиск `PhoneNumber` по `To` (inbound), fallback по `From` (outbound-тест); затем `Agent where defaultNumberId + status=active + assemblyAgentId!=null`, иначе последний `active` юзера. Нет агента → `<Say>Agent not configured</Say><Hangup/>` + `Call(status=no-agent)`. Busy: `count(Call where agentId & status=in-progress) >= maxConcurrentCalls` → `forward` + `reserveNumberId` → `<Dial>reserve</Dial>` (`busy-forwarded`), иначе `<Say>busy</Say>`.
7. **Жизненный цикл WS**: `session.ready` → pendingQueue flush + `maxDurationSeconds` (60–10800, default 180) таймер → `session.end`; `tool.call end_call` → `tool.result {call_id, result: JSON.stringify}` + `session.end`; `input.speech.started` → `{event:clear}` (barge-in); `reply.audio` → forward если `twilioStreamSid` известен; `session.ended`/`close`/`Twilio stop` → `Call status=completed`, `assemblySessionId` сохранить. Всегда слать `session.end`, иначе биллинг до 3-часового капа.

### 2.3 Данные (Prisma, `backend/prisma/schema.prisma`)
6 моделей: `User` (googleId unique, без password) → `TwilioAccount` (1:1, `authTokenEnc` AES-256-GCM via `utils/crypto.ts` + `SESSION_SECRET`, `authTokenLast4`) → `PhoneNumber[]` (unique `[userId, phoneNumber]`, E.164, `twilioSid?`); `ExternalLlmModel` (unique `[userId,name]`, `apiKeyEnc+last4`); `Agent` (`direction inbound|outbound`, `voice` default `alba`, `llmMode managed|gateway|custom`, `defaultNumberId/reserveNumberId`, `maxConcurrentCalls 1–10`, `fallbackStrategy forward|agent_pool|queue|voicemail` — активен только `forward`, `callRecord bool`, `maxDurationSeconds 60–10800`, `status draft|active|archived`, `assemblyAgentId? unique`, `publishedConfig Json?` без `api_key`, `publishedAt?`); `Call` (`twilioCallSid? unique`, `assemblySessionId?`, `direction`, `status queued|ringing|in-progress|completed|failed|no-answer|busy-forwarded + no-agent (фактически пишется)`, `from/to`, `durationSeconds?`, `transcriptText?`, `timelineJson?`, `audioUrlTransient?`, `recordingR2Key?`).

### 2.4 Frontend особенности
- Роуты: `/`, `/login` (только гости), `/docs`, `/docs/getting-started`, `/dashboard`, `/dashboard/numbers|models|inbound|outbound|analytics|settings`, `/dashboard/campaigns → redirect /dashboard/inbound`. `Campaigns.tsx` — legacy, править `Inbound.tsx`.
- `Numbers`: textarea N номеров (по одному E.164 в строке) + один `TWILIO_ACCOUNT_SID+TOKEN` на все номера. `Models`: отдельный раздел между Numbers и Inbound. `Inbound`: горизонтальная строка создания агента (`name, greeting точные слова TTS, systemPrompt, voice 16 из GET /v1/voices, LLM grouped, default/reserve number select, maxConcurrentCalls default 1, fallbackStrategy, callRecord`), кнопки `Save(draft)` + `Start/Publish (POST /v1/agents + привязка номеров)`. `Outbound`: этап 2 — `targets textarea + Upload CSV, callerId select`.
- Dev/prod без ветвления в коде, разница только в env: фронт `VITE_API_URL=""` (dev, через `vite.config.ts proxy /auth/*,/api/* → localhost:3000`) vs `https://backend-callmax-env.up.railway.app` (prod, в dashboard Pages). Бэк `DATABASE_URL` dev = публичный TCP proxy `altaria.proxy.rlwy.net:52182`, prod = `${{ Postgres.DATABASE_URL }}` (internal). `FRONTEND_URL` dev `http://localhost:5173`, prod `https://callmax.pages.dev`. Cookie `sameSite: isSecure? none:lax`, `secure:isSecure` — `None+Secure` только на https, иначе локальный 401.
- Flash-фикс: пока `useAuth loading` — скелетон `animate-pulse`, не кнопка «Войти». Logout: иконка + текст `Выйти` в `PublicLayout` (header) и `DashboardLayout` (aside), `POST /auth/logout 204` чистит cookie с теми же `sameSite` опциями.

### 2.5 Инфра и деплой (критично, не повторять ошибки)
- Railway проект `0fe2509b-120a-4bae-8077-62c9633772e4`, env `callmax env=97eb5aff-...` (рабочая), `production=c10009db-...` (пуст). Postgres `004e9d4d-...` (US East). Backend сервис `7f10a1cc-...`, URL `https://backend-callmax-env.up.railway.app`. Лишний сервис `assemblyAiProject 1eb38e4c` — под удаление (перехватывал webhook, жрал квоту free-плана 2 сервиса). Free-план: только `backend+Postgres`.
- `DATABASE_URL` заливать **только** через reference `${{ Postgres.DATABASE_URL }}` в dashboard; CLI-копирование добавляет `\n` и ломает. `migration.sql` — только UTF-8 без BOM (PowerShell `Set-Content` пишет UTF-16 с null-байтами → «string contains embedded null»). P3008: дубликаты в `_prisma_migrations` (`finished_at IS NULL`) чистить `DELETE ... WHERE finished_at IS NULL`; P3009: `migrate resolve --rolled-back <name>` затем `deploy`. `preDeployCommand=["npx prisma migrate deploy"]`. TCP-proxy после использования удалять (public endpoint).
- Авто-деплой работает на обеих платформах (с 18.08): push с изменением `backend/` → Railway (rootDirectory=backend, RAILPACK); любой push в `main` → Pages (`callmax`, root `frontend`, build `npm run build`, dist `dist`, `VITE_API_URL` в env проекта). Ручной обход: `railway up --service backend --detach`. CI: `.github/workflows/ci.yml` (backend build+tests, frontend build).
- Google Console redirect точный `https://backend-callmax-env.up.railway.app/auth/google/callback`, кеш 2–5 мин. `GOOGLE_CLIENT_SECRET` засветился в логах — рекомендована ротация (ещё не сделана).
- Локально без Docker/WSL: `cd backend; npx prisma migrate dev` / `npm run dev (:3000)` (важно из папки backend, иначе P1001/schema not found); `cd frontend; npm run dev (:5173)`. Prisma ищет схему относительно cwd. Альтернатива `railway run` (internal host туннелируется).

### 2.6 Текущий git-статус (2026-09-04)
- `main...origin/main`, HEAD `613bb65 feat: add /twilio/status callback + fix diagnostic .mjs scripts`. Последние 15 коммитов — сплошные voice-фиксы: `/twilio/status`, agent edit/delete с remote cleanup, gate debug endpoints (`config.nodeEnv`), trailing slash, GET+POST voice, pcmu при create, E.164 нормализация, outbound lookup по From.
- Грязное: `M .opencode/session-memory.md`, `M frontend/tsconfig.app.tsbuildinfo` (build-артефакт, не коммитить), `?? .opencode/plans/`, `?? .playwright-mcp/`, `?? .wrangler/` (генерируемое, проверить `.gitignore`).
- Реализовано: Этап 1 (каркас: 5 моделей + миграция + Numbers/Models/Inbound/Outbound stub, `493902e`) + Этап 2 (CRUD + bridge, `d52f544` + последующие voice-фиксы). **Не сделано из плана Этапа 2**: скачка записей `GET /v1/sessions/{id}` → R2 (`Call.audioUrlTransient/recordingR2Key/timelineJson` есть в схеме, но ничем не заполняются).

## 3. Proposed approach

Ничего не ломать: сначала зафиксировать грязное состояние + frontier, затем выбрать **один** следующий вертикальный срез. Рекомендуемый порядок (по ценности/риску):
1. Гигиена (5 мин): решить что делать с `M session-memory.md` (закоммитить или откатить), игнорировать `tsbuildinfo/.wrangler/.playwright-mcp`, удалить лишний Railway-сервис `assemblyAiProject` (разблокирует надёжный авто-деплой).
2. Frontier звонков: либо (A) запись звонков R2 (закрывает долг Этапа 2), либо (B) outbound-обзвон, либо (C) hardening inbound-бриджа (E2E прозвон). Не делать всё сразу.
3. Безопасность/долг: ротация `GOOGLE_CLIENT_SECRET`, затем `ASSEMBLYAI_API_KEY` наличие/валидация, `PUBLIC_BASE_URL` prod-check.

## 4. Step-by-step plan (следующая сессия)

1. **Зафиксировать baseline (read-only, 10 мин)**
   - `git diff -- .opencode/session-memory.md` — прочитать, решить keep/discard.
   - `railway deployments --service backend | head`, `wrangler pages deployment list --project-name callmax | head` — убедиться prod на `613bb65`.
   - `graphify update .` после любых правок кода (AST-only, бесплатно); проверить `graphify-out/GRAPH_REPORT.md` commit.
   - Verify: `git status --short`, оба деплоя SUCCESS.
2. **Выбрать срез с пользователем (1 вопрос)**
   - A: Записи R2 (fetch `GET /v1/sessions/{id}` → `artifacts.audio OGG/Opus stereo 24kHz + timeline + metadata` → скачать по pre-signed URL → залить в R2/Volume → `ffmpeg → .m4a` для Safari → заполнить `Call.*` → UI в Analytics/Calls).
   - B: Outbound (`POST /twilio/outbound`: targets textarea+CSV → `POST api.twilio.com/Accounts/{SID}/Calls` с `Url=/twilio/voice` + `StatusCallback=/twilio/status` → `Call queued→in-progress` → тот же media-stream bridge).
   - C: Hardening inbound (E2E: реальный звонок → `<Connect><Stream>` → AAI → `end_call`/`maxDuration` → `Call completed`; Playwright + `curl /twilio/voice` + `/debug/twilio-hits` (dev only)).
   - Verify: явное «делаем A|B|C» от пользователя.
3. **Если A (записи) — план работ**
   - `backend/src/assemblyai/sessions.ts` (новый): `getSession(sessionId)` + `downloadAudio(preSignedUrl)`; `backend/src/workers/recordings.ts` (новый, сейчас только `.gitkeep`): очередь после `session.ended` → fetch → upload R2 → `prisma.call.update {audioUrlTransient, recordingR2Key, timelineJson, transcriptText}`.
   - `backend/src/routes/calls.routes.ts` или расширить `GET /api/calls` в `twilioMedia.routes.ts:414`: `GET /api/calls/:id/audio` (redirect/pre-signed или прокси из R2, authGuard).
   - Фронт `Analytics.tsx` / новая `Calls.tsx`: таблица `Call` + плеер + timeline.
   - Verify: `npm --prefix backend test`, `tsc`, звонок → `Call.recordingR2Key != null`.
4. **Если B (outbound) — план работ**
   - `backend/src/routes/twilio.routes.ts`: `POST /api/outbound/campaign` (targets валидация E.164, callerId ∈ `PhoneNumber` юзера, decrypt `TwilioAccount.authTokenEnc` → Basic `SID:token` → `POST .../Accounts/{SID}/Calls.json {To, From: callerId, Url: {PUBLIC_BASE_URL}/twilio/voice, StatusCallback: .../twilio/status}`).
   - `Outbound.tsx`: targets + CSV upload + callerId select + Save/Start.
   - Verify: тестовый звонок на свой номер, `Call(direction=outbound, status=queued→completed)`.
5. **Если C (hardening) — план работ**
   - Добавить `X-Twilio-Signature` валидацию (сейчас в `TWILIO_MEDIA_STREAMS.md` требуется, в коде нет), `StatusCallback` уже есть (`/twilio/status` → terminal `completed|failed|busy|no-answer|canceled` → `updateMany`).
   - E2E чек-лист: `curl POST /twilio/voice {To,From,CallSid}` → TwiML `<Connect><Stream>`; реальный звонок → `/debug/calls` → `status completed + durationSeconds`.
   - Verify: Playwright prod (`callmax.pages.dev/dashboard` auth flow) + `curl` TwiML.

## 5. Files likely to change

| Срез | Файлы |
|---|---|
| Гигиена | `.opencode/session-memory.md` (review diff), `.gitignore` (проверить `tsbuildinfo/.wrangler/.playwright-mcp`), Railway dashboard (удалить `1eb38e4c`) |
| A записи | `backend/src/assemblyai/sessions.ts` (new), `backend/src/workers/recordings.ts` (new, сейчас `.gitkeep`), `backend/src/routes/twilioMedia.routes.ts` (`session.ended` хук + `GET /api/calls`), `backend/prisma/schema.prisma` (без изменений — поля уже есть), `frontend/src/pages/dashboard/Analytics.tsx`, `backend/package.json` (возможно `aws-sdk` для R2) |
| B outbound | `backend/src/routes/twilio.routes.ts`, `frontend/src/pages/dashboard/Outbound.tsx`, `backend/src/routes/twilioMedia.routes.ts` (lookup по From уже есть) |
| C hardening | `backend/src/routes/twilioMedia.routes.ts`, `backend/src/utils/crypto.ts` (Twilio signature helper), `backend/src/server.ts` (debug gating уже есть) |
| Не трогать без нужды | `backend/src/assemblyai/client.ts` (pcmu при create — уже починено `2a7cae6`), `backend/src/routes/agents.routes.ts` (publish/sync — стабильно), `frontend/src/App.tsx` роутинг, `vite.config.ts` proxy, `backend/src/config.ts` |

## 6. Tests / validation

- `npm --prefix backend test` (сейчас 10 passed — держать зелёным; новые тесты в `backend/test/` для выбранного среза).
- `tsc` backend + frontend — 0 ошибок; `vite build` (1676 модулей ориентир).
- `curl -i {BASE}/auth/google → 302`, `/auth/me` anon `401` / authed `200`, `ACAO: {FRONTEND_URL}`.
- `curl POST {BASE}/twilio/voice -d 'To=+...&From=+...&CallSid=CA...'` → `<?xml...<Connect><Stream url="wss://.../media-stream?callId=...">`.
- Prod Playwright: anon `/dashboard` → `/login`; authed → `Обзор`, header `Dashboard+email+Выйти`.
- Для A: `Call.recordingR2Key` заполнен, аудио играет в Safari (m4a). Для B: исходящий дошёл, `Call` терминален. Для C: inbound E2E + `durationSeconds` из `CallDuration`.

## 7. Risks, tradeoffs, open questions

- **Free-план Railway (2 сервиса)**: пока висит `assemblyAiProject`, авто-деплой `backend` ненадёжен → ручной `railway up`. Удалить дубликат первым делом.
- **Pre-signed audio URL протухает**: нельзя хранить сам URL как постоянное поле — только `session_id` + скачанный файл в R2; `audioUrlTransient` — именно transient. `ffmpeg` нужен для Safari (ogg не играет).
- **Outbound vs записи**: outbound даёт демо-ценность, записи — доверие/аналитику. Не параллелить: оба трогают `Call`-машину состояний.
- **Twilio signature**: без валидации `X-Twilio-Signature` любой может дёргать `/twilio/voice` и создавать `Call` + AAI-сессии (деньги: Voice Agent $4.50/hr, сессия висит до капа). Приоритет безопасности выше фич.
- **Голоса**: только точные ID из `GET /v1/voices` (16 в `VOICES` set: alba,eve,george,jane,jean,mary,michael,anna,charles,paul,vera,giovanni,lola,juergen,rafael,estelle); старые `claire/dawn/josh/grace/pete` — invalid. `default alba`.
- **LLM Gateway модели**: 30 gateway-моделей из `available-models.md`, default managed `llm:[]`; EU поддерживает только Anthropic/Google — мы на US, ок.
- **Открытые вопросы к пользователю**:
  1. Какой срез следующий: A (записи R2) / B (outbound) / C (hardening+signature)? (рекомендую C→A→B, если нужен демо-эффект — B→C→A)
  2. `M .opencode/session-memory.md` — коммитить текущие правки памяти или откатить?
  3. R2 vs Railway Volume для записей — что уже создано?
  4. Ротацию `GOOGLE_CLIENT_SECRET` делаем в этой сессии или откладываем?
  5. Есть ли `ASSEMBLYAI_API_KEY` и `PUBLIC_BASE_URL` в Railway `callmax env` (нужны для publish/звонков)?

## 8. Готовность к старту

Baseline собран, граф (`graphify-out/`, 362 nodes/423 edges/23 communities на 26.08) требует `graphify update .` после правок. Следующее действие — ответ пользователя на вопрос 1 (A/B/C), затем TDD-цикл по выбранному срезу с верификацией из §6.
