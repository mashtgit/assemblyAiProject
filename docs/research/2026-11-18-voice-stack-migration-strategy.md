# Стратегия миграции: Voice Agent API → каскадный голосовой стек

> **Дата:** 2026-11-18 (рев. 2 — после живой проверки STT/TTS/Gateway)
> **Статус:** историческая стратегия до реализации. Фазы 0–3 реализованы 21.11.2026; текущие механизмы описаны в `docs/voice-runtime.md`.
> **Область:** backend (Fastify + Prisma), bridge Twilio Media Streams ↔ AssemblyAI, модель данных `Agent`/`Call`, UI страницы Agents, batch-транскрипция записей.
> **Проверено:** код прочитан целиком по голосовому пути; факты сверены с живыми доками AssemblyAI, `pricing.md`, `llms/models.md`, `GET /v1/models`, `GET /v1/voices?scope=public`, живым `GET https://agents.assemblyai.com/v1/agents` (наш ключ) и живым прогоном STT 3.7 Agent ← TTS Italian (μ-law 8k) + Gateway streaming/tools.
> **Что нового в рев. 2:** снят устаревший тезис «Gateway стримит только OpenAI» (Gemini 3.6 Flash стримит и вызывает tools — проверено); добавлена стратегия смены языка TTS внутри звонка; учтён минимум чанка STT 20 мс (рекомендовано 50–100) против 20 мс у Twilio; обновлены модель/цены/даты под AssemblyAI-STT-3.7.
> **План реализации (source of truth):** `docs/superpowers/plans/2026-11-18-voice-cascade-and-tts-config.md`.
> **Обновление 19.11.2026:** открытый вопрос №1 закрыт — кастомный TTS является платформенным активом CallMax (оплачивает разработчик, не клиенты). Gemini подключается одним секретом Railway `GEMINI_PLATFORM_API`; клиентских ключей, ADC и JSON сервисного аккаунта нет. Подробности — в рев. 2 плана.
> **Обновление 21.11.2026:** собственный каскад, AAI/Gemini TTS, barge-in, playback marks, local Activate и security boundaries реализованы в `81b2b81`. Разделы «что сейчас есть» ниже фиксируют состояние **до миграции** и сохранены как обоснование решений. Phase 4/5 не начаты.

---

## 0. TL;DR

> Ниже — TL;DR исходной проблемы и выбранного решения на момент исследования. Фактическое состояние после реализации: `docs/voice-runtime.md`.

1. **Голосовой путь проекта целиком построен на Voice Agent API** (`agents.assemblyai.com`): stored agent + `session.update {agent_id}`. Это единственная часть системы, которую надо переписать.
2. **Voice Agent API официально «выводится из эксплуатации»**, но **дата отключения не опубликована**. Сегодня API отвечает `200` (проверено нашим ключом, 0 сохранённых агентов). Ничего не падает прямо сейчас — но фундамент под нами выдёргивают.
3. **Замена — каскад**: `assemblyai-stt-3-7-realtime-agent` (STT) + LLM (LLM Gateway или свой) + `AssemblyAI-TTS-1` (TTS). Всё, что раньше делал сервер AssemblyAI (turn-taking, tools, barge-in, состояние беседы, публикация агента), теперь наш код.
4. **Наш bridge уже написан как каскад, но с одним серверным звеном**: `.on("message")` — это чистый релей `pcmu 8k ↔ pcmu 8k`. Замена — вставить вместо одного WS два WS + вызов LLM. Транскодинга по-прежнему нет: `pcm_mulaw 8 kHz` поддерживают и STT, и TTS, и Twilio.
5. **Что умирает в коде:** `createAssemblyAgent`/`updateAssemblyAgent`/`ensureRemoteAgent`/`fetchLiveAgentIds`, `assemblyAgentId` как ключ маршрутизации, remote-CRUD; `publishedConfig` переосмысляется как локальный snapshot, `llmMode: "managed"` — как платформенный дефолт (`gemini-3.6-flash`), а `verifyGatewayLlmAccess` переезжает в LLM-слой.
6. **Что выживает без изменений:** Twilio (номера, субаккаунты, media streams, записи, batch-транскрипция через Twilio Voice v3), auth, биллинг звонков, `maxDuration`, `end_call`, UI-каркас.
7. **Главные технические риски:** (а) LLM Gateway **стримит Gemini** (проверено), но reasoning-токены легко съедают `max_tokens` и добавляют задержку — нужен `reasoning_effort: "minimal"` и короткие ответы; (б) barge-in теперь наш; (в) TTS-1 знает только 6 языков (RU/AR нет); (г) язык TTS фиксирован на сессию — для смены языка внутри звонка нужен отдельный TTS WS на язык.
8. **Главный организационный риск:** дедлайна нет. Поэтому миграция должна идти **dual-path за фича-флагом**, а не «в один прыжок».
9. **Отдельная мелочь, но обязательная:** batch-транскрипция записей идёт через Twilio, а не AssemblyAI, — её не трогаем. Async-модели AssemblyAI у нас не используются.
10. **Решение по архитектуре:** свой каскад в текущем backend, **без LiveKit/Pipecat**. Обоснование — раздел 4.
11. **Язык TTS — на сессию, не на utterance.** `assemblyai-tts-1` говорит любым из 6 языков любым голосом, но `language` задаётся при подключении. Для «ответить на языке звонящего, даже если он переключился» держим по WS на язык (featured-голоса говорят все шесть) или синтезируем HTTP-запросом на реплику.
12. **Twilio присылает 20 мс кадры, STT v3 принимает 20–1000 мс (рекомендовано 50–100).** Буферизовать 3–5 кадров; иначе `3007`.

---

## 1. Проверка присланных фактов

Колонка «статус» — по живым источникам на 2026-11-18, а не по памяти.

| # | Утверждение | Статус | Источник / уточнение | Следствие для нас |
|---|---|---|---|---|
| 1 | Voice Agent API объявлен устаревшим | ✅ да | `pricing.md`: «The Voice Agent API is being retired. Don't quote it for new builds.» | Миграция обязательна |
| 2 | «Новым пользователям недоступен» | ⚠️ не подтверждено | Формулировки «недоступен» нет; доки живут, наш аккаунт получает `200` | Не блокер, но и не аргумент ждать |
| 3 | Раздел Voice Agent API удалён из официального skill-репозитория | ✅ да | Свежеустановленный скилл: нет ни `agents.assemblyai.com`, ни `session.update`; `references/voice-agents.md` теперь только LiveKit/Pipecat/direct WS | Даже вендор перестал документировать свой managed-путь |
| 4 | `universal-3-pro` и `universal-3-5-pro` deprecated с 17.11.2026, замена `assemblyai-stt-3-7` | ✅ да, **с оговоркой** | Таблица депрекаций: async → `assemblyai-stt-3-7`; realtime `-3-5-pro` retire **01.02.2027**. **`universal-3-6-pro` realtime — GA, не deprecated** («still fully supported») | Есть запасной путь: 3.6 Pro как промежуточная мишень |
| 5 | `assemblyai-stt-3-7-realtime-agent` — «для агентов», с Voice Focus, keyterm prompting, context carryover | ✅ да | Model selection + streaming API spec: 32 языка, `voice_focus`, `keyterms_prompt`, `agent_context`, `mode: manual` только у этой модели | Целевая STT-модель |
| 6 | `AssemblyAI-TTS-1`, стриминг, клонирование, 6 языков (en/es/de/fr/it/pt), $15/1M символов | ✅ да | `pricing.md`, TTS reference | Русского нет — открытый вопрос №1 |
| 7 | «GA 28 октября, TTFB <100 мс» | ⚠️ частично | Запуск **27.10.2026** (pricing «launched October 27»); «<100 мс» в доках не нашёл — только «streams as it is synthesized» | Не закладывать TTFB в бюджет без замера |
| 8 | LLM Gateway = OpenAI-совместимый `https://llm-gateway.assemblyai.com/v1`, есть Claude Opus 5.5 | ✅ да | `GET /v1/models` → 60 моделей, `claude-opus-5-5` присутствует; EU: `llm-gateway.eu.assemblyai.com` (OpenAI-модели только US) | Готовый LLM-слой под одним ключом |
| 9 | Стриминг через Gateway только для OpenAI-моделей | ❌ **устарело** | Живой запрос 2026-11-18: `gemini-3.6-flash`, `stream:true` → `200`, SSE-чанки; tool calling тоже работает. В `pricing.md` оговорка «streaming with tool calling on gpt-5-nano/qwen3» — это про гарантию, а не про полный список | Ограничение снято; Gemini можно оставить (см. 5.4) |
| 10 | Старый `wss://api.assemblyai.com/v2/realtime/ws` неактивен, нужен `/v3/ws` | ✅ да | Docs: v3 endpoints, `410` на v2 | Мы и так на v3 |
| 11 | LeMUR устарел → LLM Gateway | ✅ да | Skill + migration guide | Не используется |
| 12 | Legacy Summarization / Auto Chapters → ошибки с 20.10.2026 | ✅ да | Changelog 2026-10-06 | Не используется |
| 13 | В каскаде нет «managed-модели», LLM обязателен и оплачивается отдельно | ✅ да | В Voice Agent API `llm` опционален; в каскаде LLM-вызов пишем сами | `llmMode: "managed"` переопределяется как платформенный дефолт |
| 14 | Перебивания, tool-loop, история, запись — на нас | ✅ да | Docs: barge-in = «stop your TTS playback»; tools = обычный OpenAI tool calling | Объём работ (раздел 5) |
| 15 | `assemblyai-stt-3-7-realtime-agent` доступен нашему ключу | ✅ да | Живой `Begin`: `model=assemblyai-stt-3-7-realtime-agent`, `mode=balanced`, `api_version=2025-05-12` | Целевая модель подтверждена |
| 16 | 3.7 Agent понимает итальянский в μ-law 8k | ✅ да | TTS `aai-alba`/`italian` → 4.72 c μ-law → STT: `"Ciao, come stai? ..."`, `language_code:"it"`, confidence 0.897 | Языковой контур работает без транскодинга |
| 17 | TTS `language` — на сессию | ✅ да | `Begin.configuration.language=italian`; docs: `language` — параметр подключения; `assemblyai-tts-1` говорит любым голосом все 6 | Нужен WS на язык (см. 5.5) |
| 18 | Twilio 20 мс < минимума STT 20 мс | ✅ да | Streaming v3: чанк 20–1000 мс; Twilio media — 20 мс | Буферизовать (см. 5.1) |

**Отдельно проверено по нашему каталогу голосов** (`GET https://tts.us.assemblyai.com/v1/voices?scope=public`, 4 073 голоса):

| Наш voice | TTS `voice_id` | Статус |
|---|---|---|
| alba, eve, george, jane, jean, mary, michael, anna, charles, paul, vera | `aai-<name>` | ✅ 11 встроенных голосов модели (в каталоге их нет — они built-in) |
| lola | `aai-lola` | ✅ British English |
| giovanni | `aai-giovanni` | ✅ Italian |
| rafael | `aai-rafael` | ✅ Spanish |
| estelle | `aai-estelle` | ✅ French |
| **juergen** | **`aai-klausjurgen`** | ⚠️ слаг не совпадает с именем (German, Klaus-Jürgen) |

Вывод: 16 голосов переносятся 1:1, кроме `juergen` — нужна явная таблица маппинга, а не `aai-${voice}`.

---

## 2. Что было до реализации (карта кода на 18.11.2026)

### 2.1 Голосовой путь

| Файл | LOC | Роль | Судьба |
|---|---|---|---|
| `backend/src/routes/twilioMedia.routes.ts` | 969 | TwiML, media-stream bridge, телеметрия, `/api/calls*` | **Ядро переписывания** (только блок bridge, ~строки 600–860) |
| `backend/src/assemblyai/client.ts` | 287 | CRUD stored-агентов в `agents.assemblyai.com`, probe LLM | **Удаляется** (probe переезжает в LLM-слой) |
| `backend/src/routes/agents.routes.ts` | 525 | CRUD + publish/unpublish агента, валидация голосов/LLM | Переписывается: publish → «валидация и сохранение» |
| `backend/src/assemblyai/gatewayModels.ts` | 27 | whitelist моделей Gateway (статический) | Остаётся (обновить список) |
| `backend/src/routes/llmModels.routes.ts` | 118 | `GET` моделей Gateway/кастомных | Остаётся |
| `backend/src/routes/llmGateway.routes.ts` | 20 | прокси к Gateway | Остаётся, станет горячим |
| `backend/src/config.ts` | 55 | `aaiEndpointHost` (= agents host), `assemblyAiApiKey` | `aaiEndpointHost` умирает; ключ остаётся |
| `backend/src/server.ts` | ~80 | boot-диагностика (`aaiHost`, key last4/sha) | Подчистить |
| `frontend/src/pages/dashboard/Agents.tsx` | 576 | форма агента, голоса, режимы LLM | Точечные изменения (5.10, 6) |
| `backend/src/twilio/voiceConfigs.ts` | ~320 | запись, Twilio batch-транскрипция | **Не трогаем** |

### 2.2 Модель данных (что живёт в БД сейчас)

`Agent`: `voice` (bare name), `systemPrompt`, `greeting`, `llmMode`, `llmGatewayModelId`, `externalLlmModelId`, `maxDurationSeconds`, `callRecord`, `callTranscript`, **`assemblyAgentId`**, **`publishedConfig`**, **`publishedAt`**, `maxConcurrentCalls`, `fallbackStrategy`.

`Call`: `assemblySessionId`, `transcriptText`, `timelineJson`, `twilioRecordingSid`, cost-поля.

### 2.3 Что важного выяснилось

- **Транскрипты звонков уже не от AssemblyAI.** `callTranscript` → запись Twilio → `POST voice.twilio.com/v3/Transcriptions` → callback → `transcriptText`/`timelineJson`. Миграция на них **не влияет**.
- **Аудио уже pcmu/8k в обе стороны.** Twilio μ-law 8k → `input.audio` → AAI; `reply.audio` → Twilio `media.payload`. Ноль транскодинга. Это сохраняется и в каскаде (STT `encoding=pcm_mulaw&sample_rate=8000`, TTS `encoding=pcm_mulaw&sample_rate=8000`).
- **Всё управление звонком уже наше**: `maxDuration` таймер, `end_call` tool, goodbye-grace, hangup PSTN, биллинг. Просто сейчас они дёргают события Voice Agent API.

---

## 3. Что и когда ломается (таймлайн)

| Дата | Событие | Касается нас? |
|---|---|---|
| сейчас | Voice Agent API работает, дата отключения не опубликована | Работаем, но это заёмное время |
| 17.11.2026 | `universal-3-pro`, `universal-3-5-pro` — deprecated; **запущен AssemblyAI-STT-3.7** | Нет (мы не на них), но 3.7 Agent — наша целевая модель |
| **08.12.2026** | У аккаунтов без явного `speech_models` дефолт async-модели меняется автоматически | Нет: async не используем. Проверить, что нигде нет «голого» `/v2/transcript` |
| **01.02.2027** | Retirement `universal-3-5-pro` (realtime) | Нет, но это дата, после которой «запасной» 3.5 Pro исчезнет |
| TBA | Retirement Voice Agent API | **Наш дедлайн** |

Практический вывод: расписание не наше. Планировать надо по принципу «dual-run, потом cutover», а не по календарю.

---

## 4. Целевая архитектура: три варианта

### Вариант A — свой каскад внутри текущего backend (**рекомендуется**)

```
Twilio Media Stream (pcmu 8k, base64 JSON)
        │
        ├──► STT WS:  wss://streaming.assemblyai.com/v3/ws
        │             speech_model=assemblyai-stt-3-7-realtime-agent
        │             encoding=pcm_mulaw&sample_rate=8000&mode=balanced
        │             + keyterms_prompt, agent_context, voice_focus
        │        ▲ Turn(end_of_turn) / SpeechStarted
        │
        ├──► LLM:     POST {base_url}/chat/completions (stream, tools)
        │             LLM Gateway | свой OpenAI-совместимый
        │        ▲ tokens / tool_calls
        │
        └──► TTS WS:  wss://tts.us.assemblyai.com/v1/ws
                      voice_id=aai-*, encoding=pcm_mulaw&sample_rate=8000
                      Generate (по токенам) → Flush (граница фразы)
                      Cancel (barge-in)
                 ▲ Audio (base64 pcmu 8k)
```

Плюсы: нет нового рантайма и нового деплоя; bridge, телеметрия, `end_call`, `maxDuration`, hangup, биллинг — уже написаны; ноль транскодинга; один ключ и один счёт на STT+TTS+LLM; полный контроль над задержкой и barge-in.

Минусы: всю логику беседы пишем сами; Node = один поток событий на звонок (при `maxConcurrentCalls` нужно следить за backpressure).

### Вариант B — LiveKit (self-hosted или Cloud)

Плюсы: turn-detector, interruption-логика, микшер, масштабирование, готовые плагины `assemblyai` + `assemblyai` TTS.
Минусы: второй рантайм (Python) или второй вендор; наша телефония уже на Twilio Media Streams — придётся либо оставить Twilio SIP-транк, либо городить мост; теряем существующий код и тесты; зависимость от версий плагинов (в доках прямо предупреждают, что Pipecat/Node-плагин по умолчанию на `universal-3-5-pro` — то есть та же проблема дрейфа).

### Вариант C — Pipecat (официальный референс)

Официальный `AssemblyAI-Solutions/assemblyai-pipecat-reference-voice-agent` — самый короткий путь к корректному barge-in, `WordBoundaries` и Twilio Media Streams. Плюсы: меньше своей логики, поддерживаемый референс. Минусы: второй Python-рантайм и второй деплой (на Railway free это уже за пределами ~2 сервисов), межсервисная передача конфига агента, два языка в команде, отдельная наблюдаемость. Смысл появляется, если готовы платить за ещё один сервис и не хотите владеть orchestration.

### Рекомендация

**A.** Причины: у нас уже есть работающий media-bridge и вся телефония; каскад A — это сокращение кода (минус CRUD stored-агентов), а не рост; B/C добавляют инфраструктуру ради функциональности, которую нам нужно ровно в объёме «перебивание + tools + контекст». Официальный Pipecat-референс используем как эталон поведения (TTS `Cancel`/`WordBoundaries`, turn-taking), но не тащим его рантайм. Если позже понадобится масштабирование на сотни одновременных звонков, сложный мультипартийный микс или команда на Python — тогда B/C, и это будет осознанный переход.

### 4.1 Последовательность одного turn (вариант A)

1. Twilio `start` → загрузить агента, открыть STT, предоткрыть TTS для `languageCodes` (или один язык), синтезировать greeting, отправить `agent_context = greeting`.
2. Twilio `media` (20 мс) → буфер 60–100 мс → binary в STT.
3. STT `Turn` с `end_of_turn:true` → добавить `user`-сообщение + `turn.language_code` в историю.
4. Если агент ещё говорит, а пришёл `SpeechStarted` → Twilio `clear`, TTS `Cancel`, abort LLM; `WordBoundaries` обрезает историю.
5. LLM `stream:true` + tools → по предложениям `Generate` в TTS выбранного языка; `Flush` на границе ответа.
6. TTS `Audio` (base64 μ-law) → Twilio `media`; `WordBoundaries` → счётчик услышанного; `FlushDone` → `agent_context = reply`.
7. `end_call` → дождаться `FlushDone`/goodbye-grace → hangup; `maxDuration` — независимый таймер; `teardown` закрывает STT/TTS и чистит карту сессий.

---

## 5. Ключевые технические решения

### 5.1 Аудио: остаёмся в pcmu/8k, без транскодинга

- Twilio → STT: `encoding=pcm_mulaw&sample_rate=8000`, binary/JSON по спеке STT.
- TTS → Twilio: `encoding=pcm_mulaw&sample_rate=8000`, `Audio.audio` — base64, кладётся прямо в `media.payload`.
- 8k μ-law не апсемплить (доки AssemblyAI прямо предупреждают: апсемплинг ухудшает точность).
- **Чанки:** Twilio media — 20 мс (160 байт μ-law). STT v3 принимает 20–1000 мс. Буферизовать 3–5 кадров (60–100 мс) на звонок; иначе сокет закроется `3007`. Это первое, что сломается при прямом релее.

### 5.2 STT: `assemblyai-stt-3-7-realtime-agent`

| Параметр | Значение | Почему |
|---|---|---|
| `speech_model` | `assemblyai-stt-3-7-realtime-agent` | Единственная recommended-модель для агентов; `mode=manual` только у неё |
| `mode` | `balanced` (старт) | Дефолты 128/1280 мс; `min_latency` режет сущности, `max_accuracy` удлиняет паузы; `manual` — только 3.7 Agent, если свой VAD |
| `encoding` / `sample_rate` | `pcm_mulaw` / `8000` | Ноль транскодинга |
| `keyterms_prompt` | из конфига агента (≤100 терминов) | Замена «магии» managed-модели; новое поле в `Agent` |
| `agent_context` | последняя реплика агента (TTS-текст) | Context carryover: точность на коротких ответах («да», номер) |
| `voice_focus` | `near-field` для телефона (проверить на записях) | +$0.10/час, но телефонный тракт шумный |
| `language_codes` | по конфигу (например `["en","it","es"]`), иначе не задавать | 32 языка, code-switching нативный; сужает поиск на коротких репликах |
| `language_detection` | `true` | `Turn` несёт `language_code` (проверено: `it`, 0.897) — этим выбираем язык TTS |
| `max_turn_silence` | настроить под сценарий (сбор номеров) | `min_turn_silence=1000` на время сбора сущности |

`Begin.configuration` эхом показывает только часть параметров (мы видели `model/mode/voice_focus`, но не `language_codes`). Не считать отсутствие эха ошибкой; проверять фактический `Turn.language_code`.

Замер после первого прогона: `Begin.configuration.model` **обязательно** проверять — неизвестные query-параметры молча игнорируются.

### 5.3 Turn detection: пресеты, не `manual`

`manual` (+ `ForceEndpoint`) нужен, только если мы приносим собственный turn-detector. Своего у нас нет и не требуется: entity-aware endpointing уже решает проблему «номер телефона разорван на три реплики». Стартуем с `balanced`, тюним `min_turn_silence`/`max_turn_silence` по реальным звонкам.

Best practices: начинать с `min_turn_silence=100`, `max_turn_silence=1000`; увеличивать только при разрыве сущностей. `interruption_delay=0` (дефолт 3.7 Agent) — для самого быстрого barge-in; если агент перебивает сам себя, поднять `vad_threshold`/`interruption_delay` или включить Voice Focus.

### 5.4 LLM: Gemini через Gateway стримит и вызывает tools (проверено)

Раньше здесь стоял тезис «Gateway стримит только OpenAI-модели». Он устарел: живой запрос 2026-11-18 к `llm-gateway.assemblyai.com/v1/chat/completions` с `model:"gemini-3.6-flash"`, `stream:true`, `tools` вернул `200`, SSE-чанки и `tool_calls`. Первый контент — ~1.37 с, tool call — ~1.36 с (включая сеть/холодный старт; в проде будет лучше).

Правила:

- `stream:true`, `tools`, `tool_choice:"auto"`; tool-схема — OpenAI nested (`{type:"function", function:{...}}`), текущий `END_CALL_TOOL` конвертировать.
- `reasoning_effort:"minimal"` (проверено) или `reasoning:{effort:"low"}`. Без этого Gemini 3.6 Flash тратит `max_tokens` на reasoning: тест с `max_tokens:20` вернул пустой `content` и `reasoning_tokens:17`. Для голоса ставить `max_tokens` 300–500 и просить короткие ответы.
- `managed` в текущем UI не имеет аналога. Либо платформенный дефолт `gemini-3.6-flash` через Gateway (ключ платформы), либо миграция в `gateway` с явной моделью. Не оставлять «managed» как неизвестную модель.
- Проверка доступа к модели — на publish (`verifyGatewayLlmAccess`), потому что доступность зависит от аккаунта.
- Если нужна минимальная задержка: `gemini-3.5-flash-lite` или `gemma-4-31b`; OpenAI-модели — запасной путь, если Gateway когда-нибудь ограничит стриминг.
- `end_call`: модель может вернуть `content` + `tool_calls` в одном turn. Сначала отдать текст в TTS, затем корректно завершить звонок после `FlushDone`/goodbye-grace; tool result отправлять только если планируется ещё один LLM-turn.

### 5.5 TTS: WS на язык; один WS на звонок — только если язык не меняется

`assemblyai-tts-1` говорит любым голосом все шесть языков, но `language` — параметр **подключения**, а не `Generate`. Поэтому:

- **Если язык фиксирован на звонок:** держим один WS на звонок (как в официальном Pipecat-референсе).
- **Если нужен ответ на языке текущей реплики (наш кейс IT/ES/EN):** держим `Map<language, TTSSession>`, открываем лениво на первый ответ на этом языке, переиспользуем, закрываем неиспользуемые. Максимум 2–3 языка на звонок.
- **Голос:** для качества выбирать голос, родной для языка (`aai-giovanni` — it, `aai-rafael` — es, `aai-estelle` — fr, `aai-klausjurgen` — de, `aai-antonioluis`/`aai-vanina` — es-MX); featured 11 говорят все шесть, но с акцентом. Маппинг `juergen → aai-klausjurgen` обязателен; не делать `aai-${voice}`.
- **MVP:** можно оставить выбранный featured-голос (`aai-mary`) и открывать WS с `language=italian` — это уже убирает английскую озвучку Voice Agent. Родные голоса по языкам — следующий шаг качества, не блокер.
- **Протокол:** `Generate` (до 2000 символов) по мере токенов/предложений, `Flush` на границе фразы, `Cancel` на barge-in, `Terminate` при teardown. `WordBoundaries` — чтобы обрезать историю до реально услышанного.
- **Темп:** после первых ~1500 символов сервер принимает текст ~100 симв/с; не вываливать весь ответ одним `Generate`, резать по предложениям.
- **Лимиты:** 3600 с на сессию; free — 5 новых сессий/мин, paid — 100/мин; `KeepAlive` при простое >120 с; закрывать сразу после звонка.
- **6 языков:** en/es/de/fr/it/pt. RU/AR нет — либо второй TTS-провайдер (Gemini Flash-Lite TTS), либо продуктовое ограничение.
- **Альтернатива:** HTTP `POST /v1/speech` на реплику с `language` в body — проще переключение, но нет `Cancel` и выше overhead на реплику; не дефолт.

### 5.6 Barge-in: наш, и он трёхсоставный

У `3-7-realtime-agent` `interruption_delay = 0` по умолчанию → `SpeechStarted` приходит очень рано.

1. `SpeechStarted` → Twilio `{"event":"clear"}` (сбросить буфер воспроизведения).
2. → TTS `{"type":"Cancel"}`.
3. → оборвать LLM-стрим и не дописывать ответ в историю как произнесённый.
4. → по `WordBoundaries` обрезать assistant-сообщение до слов, которые caller успел услышать (или хотя бы залогировать; это влияет на следующий turn).

Дополнительно: фильтр коротких реплик («мгм», «ага») — либо через `vad_threshold`/`interruption_delay`, либо в коде (порог по длине слова). Это то, что раньше делал managed-сервер.

### 5.7 Состояние беседы

У нас появляется `messages[]` на звонок: `system + история + tool-результаты`. Живёт в памяти звонка (и в `timelineJson`, если нужно для аудита). `agent_context` обновляем после каждой реплики агента. `previous_context_n_turns` не трогаем (серверный дефолт).

### 5.8 Запись и транскрипты

Ничего не меняется: запись — Twilio (`callRecord` + recording config), транскрипт — Twilio Voice v3 batch. Единственное: `assemblySessionId` теряет смысл «сессии Voice Agent» → переиспользуем под STT session id (для диагностики) или оставляем пустым; batch-транскрипт остаётся источником истины.

### 5.9 Управление звонком

`maxDurationSeconds`, `end_call`+goodbye-grace, PSTN hangup, cost backfill — переносятся как есть, меняются только триггеры (сейчас `session.ended`/`reply.done` → станет `Termination` TTS / `Terminate` STT / наш таймер).

### 5.10 Стоимость (на 3-минутный звонок, ориентир)

| Слой | Ставка | 3 мин |
|---|---|---|
| STT `3-7-realtime-agent` | $0.45/час | $0.0225 |
| Voice Focus (если включим) | +$0.10/час | +$0.005 |
| TTS | $15/1M символов (≈130 симв/реплика) | ≈$0.004–0.008 |
| LLM | по провайдеру | зависит от модели |
| Twilio | по тарифу | без изменений |

Плюс нужно отдельно посчитать, что мы платили Voice Agent API (там LLM+TTS были внутри) — это вопрос к биллингу, не к коду.

---

## 6. Влияние на данные, API и UI

### 6.1 Prisma / Postgres

| Поле | Действие | Примечание |
|---|---|---|
| `Agent.assemblyAgentId` | удалить (после cutover) | Пока нужен для отката → оставить до фазы 4 |
| `Agent.publishedConfig` / `publishedAt` | переосмыслить: снапшот локального конфига + `validatedAt` | Публикация больше не создаёт удалённую сущность |
| `Agent.llmMode` `"managed"` | переопределить как «платформенный дефолт» (`gemini-3.6-flash` через Gateway) или мигрировать в `gateway` + конкретная модель | У managed-модели нет аналога; молчаливая замена недопустима |
| `Agent.voice` | оставить bare name + таблицу маппинга (`aai-*`, `juergen→aai-klausjurgen`) | Или сразу хранить `voice_id`; не string-concat |
| `Agent` новое | `keyterms` (`String[]`), `languageCodes` (`String[]`), `sttMode`, `voiceFocus`, `voiceByLanguage` (JSON, опционально) | Параметры, которых раньше не было |
| `Call.assemblySessionId` | либо STT session id, либо deprecated | Не ломает аналитику |
| `Call.transcriptText/timelineJson` | без изменений | Источник — Twilio |

### 6.2 API и фронт

- `POST /api/agents/:id/publish` → «validate & activate»: проверка LLM-доступа (probe), проверка `voice_id` в TTS-каталоге, проверка keyterms; без сетевого CRUD.
- `Agents.tsx`: «Managed» → «Default (Gemini 3.6 Flash)» или убрать; голоса подписать человекочитаемо; добавить языки/keyterms/voice_focus; предупреждение, что reasoning-модель отвечает медленнее.
- `server.ts`: boot-диагностика `aaiHost` → адреса STT/TTS/Gateway.
- Docs-страницы (`DocsGettingStarted`, `DocsOverview`) — обновить описание архитектуры.

### 6.3 Тесты

Удаляются/переписываются: `assemblyai.create.test.ts`, `assemblyai.update.test.ts`, `assemblyai.ensure.test.ts`, `agents.publish.id-stable.test.ts`, `agents.per-account-config.test.ts`, `agents.routes.test.ts` (частично).
Появляются: turn-loop, barge-in/Cancel, tool-loop (лимит раундов), voice-mapping (`juergen`), обработка обрыва одного из трёх WS, `maxDuration`/`end_call` на новых событиях.

### 6.4 Карта изменений по функциям

| Файл / функция | Сейчас | После |
|---|---|---|
| `twilioMedia.routes.ts` → `handleTwilioVoice` | ищет агента по `assemblyAgentId != null`; логирует `assemblyId` | ищет по `status:"active"` + `publishedAt`; remote id не нужен |
| `twilioMedia.routes.ts` → `runBridge` (внутри WS) | один WS к Voice Agent, `session.update {agent_id}`, `reply.audio` → Twilio | ветка `engine`: `runLegacyBridge` (как есть) / `runByoBridge` (STT+LLM+TTS); Twilio demux и `teardown` переиспользуются |
| `twilioMedia.routes.ts` → `ensureSetup` | ждёт `start` и грузит `agent.assemblyAgentId` | то же, но без remote id; грузит локальный конфиг + языки/голос |
| `assemblyai/client.ts` | `create/update/ensure/delete/get/fetchLiveAgentIds` + probe | CRUD удалить; `verifyGatewayLlmAccess` переехать в `voice/llm.ts`; `END_CALL_TOOL` конвертировать в OpenAI-схему |
| `agents.routes.ts` → `buildLlm` | `managed` → пустой `llm` для Voice Agent | `managed` → платформенный `gemini-3.6-flash` (Gateway); `gateway/custom` — как есть |
| `agents.routes.ts` → `buildPublishUpdate` | добавляет `assemblyAgentId` | только локальный snapshot + `publishedAt`; remote id не пишется |
| `agents.routes.ts` → `POST /api/agents` / `PUT /:id` | создаёт/обновляет remote agent, self-heal | только БД; remote-блок удалить; валидация LLM/voice остаётся |
| `agents.routes.ts` → `DELETE /:id` | `deleteRemote` → 409, удаляет remote | удаляет только локально; `deleteRemote` убрать из API/UI |
| `agents.routes.ts` → `POST /:id/publish` | create/ensure remote + `assemblyAgentId` | probe LLM + voice + keyterms → `status:"active"`, `publishedAt`, локальный snapshot |
| `server.ts` boot | `fetchLiveAgentIds` | удалить; логировать только версии/хосты |
| `config.ts` | `aaiEndpointHost` (agents) | `aaiStreamingHost`, `aaiTtsHost`, `aaiLlmGatewayUrl`, `voiceEngine`, `voiceTtsProvider`; EU — согласованно |
| `frontend/Agents.tsx` | проверки `assemblyAgentId`, copy «mirrored in AssemblyAI» | проверки `publishedAt`/`status`; copy «published»; языки/голос |
| `frontend/lib/api.ts` | publish → `{agent, assemblyAgentId}` | publish → `{agent}`; тип `Agent` без обязательного remote id |

---

## 7. Риски

| Риск | Влияние | Смягчение |
|---|---|---|
| Нет даты отключения Voice Agent API | Нельзя планировать «к дате» | Dual-path за флагом; cutover по готовности, а не по календарю |
| Дрейф документации (3.7 вышла вчера по меркам депрекаций; скилл ещё на 3.6) | Неверные параметры в коде | Валидация через `Begin.configuration`, интеграционный прогон до cutover |
| Reasoning-токены Gemini съедают `max_tokens`/задержку | Пустой или поздний первый звук | `reasoning_effort:"minimal"`, `max_tokens` 300–500, короткие ответы, publish-probe |
| Язык TTS фиксирован на сессию | При смене языка внутри звонка — неверный акцент/язык | WS на язык (Map), featured-голоса, предоткрытие языков агента |
| Twilio 20 мс < минимума STT 20 мс | Сокет `3007`, звонок без распознавания | Буфер 60–100 мс на звонок; тест на реальном номере |
| Barge-in без managed-логики | Агент перебивает сам себя / не перебивается | Трёхступенчатый Cancel + `WordBoundaries` + фильтр коротких реплик + `voice_focus` |
| В TTS нет русского/арабского | Невозможен RU/AR-голос | Открытый вопрос №1; второй TTS-провайдер (Gemini Flash-Lite) |
| 3.7 Agent вышел 17.11, референсы ещё на 3.6/3.5 | Дрейф параметров | Проверять `Begin.configuration`; 3.7 — one-line `speech_model`; тест на нашем ключе уже прошёл |
| Рост числа компонентов (3 WS/HTTP на звонок) | Сложнее диагностика | Единый `callId` в логах всех трёх сокетов; таймауты/реконнект как в текущем bridge |
| Стоимость меняется (3 статьи вместо 1) | Непредсказуемый unit-economics | Замер на 10 реальных звонках до cutover |
| Нет экспорта stored-агентов | Нельзя «снять» конфиг с сервера | Конфиг уже наш в БД; перед cutover сверить `GET /v1/agents/{id}` с `publishedConfig` |

---

## 8. Стратегия перехода по фазам

Каждая фаза заканчивается гейтом; без гейта следующая не начинается.

**Фаза 0 — фиксация решений.** Эта стратегия → ADR (`docs/adr/`): выбор «свой каскад», маппинг голосов, дефолтная LLM-модель (`gemini-3.6-flash` + minimal reasoning), набор языков (IT/ES/EN? +RU/AR?), судьба `assemblyAgentId`. Гейт: решения приняты владельцем продукта; для RU/AR выбран второй TTS-провайдер или зафиксировано ограничение.

**Фаза 1 — каскадный скелет за флагом.** Новый модуль (STT-loop + LLM-вызов + TTS-loop) рядом с существующим bridge; флаг на уровне номера/агента. UI не меняется. Гейт: один тестовый номер, 10 звонков, замер latency (EOT → первый звук), стоимости, отсутствие регрессий в записи/биллинге; отдельный прогон IT→EN→IT на одном звонке (TTS-сессии на язык).

**Фаза 2 — паритет.** Barge-in, `WordBoundaries`, tools (`end_call`+лимит раундов), контекст (`agent_context`), `maxDuration`, goodbye-grace, keyterms, voice-mapping, буфер 60–100 мс. Гейт: A/B на реальных сценариях (входящие, сбор номера, перевод в fallback-стратегии).

**Фаза 3 — cutover новых агентов.** Новые агенты публикуются только в каскад; старые работают на Voice Agent API. Гейт: сутки без инцидентов на новых.

**Фаза 4 — уборка.** Удаление `assemblyai/client.ts`, полей `assemblyAgentId`/`publishedConfig`, миграция `llmMode: "managed"`, чистка UI и boot-диагностики. Гейт: тесты зелёные, прод чистый день.

**Фаза 5 — документация.** Обновить `AGENTS.md` (раздел про Voice Agent API), `docs/agents/`, скилл проекта, README.

Порядок принципиален: **сначала работает новое, потом удаляется старое**. Обратный порядок оставляет нас без голосового продукта при первом же сюрпризе.

---

## 9. Открытые вопросы (нужны ответы до плана)

1. **Русский голос нужен?** TTS-1 не поддерживает RU (en/es/de/fr/it/pt). Если да — нужен второй TTS-провайдер, и это меняет архитектуру TTS-слоя.
2. **LLM:** оставляем `gemini-3.6-flash` (стриминг+tools проверены) с `reasoning_effort:"minimal"` или берём `gemini-3.5-flash-lite`/`gemma-4-31b` ради задержки? Нужен замер на реальных звонках.
3. **Исходящие кампании** (`Campaigns.tsx`) остаются в скоупе? Их логика тоже завязана на агента/сессию.
4. **Регион данных:** нужен ли EU-контур (STT/TTS/LLM) — это три разных хоста.
5. **Pipecat-сайдкар** нужен? Официальный референс — самый короткий путь к корректному barge-in, но это второй Python-рантайм и, вероятно, платный план Railway. Если нет — свой каскад в Node (рекомендация).
6. **Что делаем со старыми агентами** после cutover: переводим все сразу или оставляем на Voice Agent API до его отключения?
7. **Кто владелец метрик качества** (WER, entity misses, доля перебиваний) на реальных звонках — без них гейты фаз 1–3 субъективны.
8. **Смена языка внутри звонка** обязательна (IT→EN→IT), или достаточно «язык звонка определяется по первой реплике»? От этого зависит, один TTS WS или Map по языкам.
9. **Голос:** один featured-голос на все языки (проще, акцент) или голос, родной для каждого языка (качество, но UI выбора голоса по языку)?

---

## 10. Что эта стратегия НЕ решает

- Не содержит пошагового плана реализации (файлы, диффы, порядок задач) — это следующий артефакт.
- Не выбирает финальную LLM-модель и не считает точный unit-economics.
- Не описывает миграцию исторических данных (кроме судьбы полей).
- Не касается Twilio-части (номера, субаккаунты, fallback-стратегии) — она вне зоны изменений.

---

## 11. Источники

| Источник | Что взято |
|---|---|
| `https://www.assemblyai.com/pricing.md` (last updated 2026-11-10) | Статус Voice Agent API, цены STT/TTS, рекомендованные модели |
| `https://www.assemblyai.com/docs/getting-started/model-versions-and-deprecations.md` | Даты депрекаций, 17.11.2026, retire 01.02.2027 |
| `https://www.assemblyai.com/docs/streaming/select-the-speech-model.md` | `assemblyai-stt-3-7-realtime-agent` как recommended, отличия от 3.6 Pro |
| `https://www.assemblyai.com/docs/streaming/api-spec/streaming-websocket.md` | Параметры `mode`/`manual`, `interruption_delay=0`, `voice_focus`, `agent_context` |
| `https://www.assemblyai.com/docs/streaming/turn-detection.md` | Entity-aware endpointing, пресеты, `ForceEndpoint`, режим manual |
| `https://www.assemblyai.com/docs/tts/voices.md`, `.../text-to-speech.md`, `.../tts/getting-started/quickstart.md` | WebSocket-протокол TTS (`Generate`/`Flush`/`Cancel`/`Terminate`), `pcm_mulaw`, лимиты |
| `GET https://llm-gateway.assemblyai.com/v1/models` | 60 моделей, `claude-opus-5-5` |
| `https://www.assemblyai.com/docs/llm-gateway/overview.md` | Регионы, OpenAI-совместимый контракт; тезис «streaming only OpenAI» проверен и **опровергнут** живым запросом |
| `https://www.assemblyai.com/llms/models.md` (2026-11-17) | 3.7 Agent, 32 языка, замена 3.6, Voice Agent API retirement |
| `https://www.assemblyai.com/docs/tts/voices#voice-and-language` | `language` — на сессию; TTS-1 говорит любым голосом все 6; качество лучше в родном языке |
| `https://github.com/AssemblyAI-Solutions/assemblyai-pipecat-reference-voice-agent` | Официальный референс: Twilio Media Streams, AAI TTS-сервис, `WordBoundaries`, barge-in |
| Живой прогон 2026-11-18 | STT 3.7 Agent `Begin`; TTS `aai-alba`/italian 4.72 c μ-law → STT `language_code:"it"`; Gateway `gemini-3.6-flash` stream+tools |
| `GET https://tts.us.assemblyai.com/v1/voices?scope=public` | 4 073 голоса, проверка маппинга 16 наших голосов |
| `GET https://agents.assemblyai.com/v1/agents` (наш ключ, 2026-11-18) | `200`, 0 агентов — API жив |
| `https://www.assemblyai.com/changelog.md` | 20.10.2026 (summarization/chapters), история Voice Agent API |
| Локально: `.agents/skills/assemblyai/**`, `backend/src/**`, `backend/prisma/schema.prisma` | Карта кода, протоколы, модель данных |
| `docs/research/2026-11-11-assemblyai-platform-update-and-migration-context.md` | Предыдущее исследование; расхождения отмечены в разделе 1 |

---

## 12. Журнал живой проверки (2026-11-18, без секретов)

| Что | Команда/условие | Результат |
|---|---|---|
| STT 3.7 Agent доступен | WS `streaming.us.assemblyai.com/v3/ws?speech_model=assemblyai-stt-3-7-realtime-agent&sample_rate=8000&encoding=pcm_mulaw&mode=balanced&language_detection=true` | `Begin`: `model=assemblyai-stt-3-7-realtime-agent`, `mode=balanced`, `api_version=2025-05-12` |
| TTS итальянский, μ-law 8k | WS `tts.us.assemblyai.com/v1/ws?voice_id=aai-alba&encoding=pcm_mulaw&sample_rate=8000&language=italian`, `Generate` + `Flush` | `FlushDone`: 4720 мс, 37 760 байт; `WordBoundaries` пришли |
| TTS → STT без транскодинга | тот же μ-law поток → STT 3.7 Agent, чанки 100 мс | Финальный `Turn`: `"Ciao, come stai? Vorrei prenotare un tavolo per 2 persone."`, `language_code:"it"`, `language_confidence:0.897` |
| Gateway streaming Gemini | `POST /v1/chat/completions`, `model:"gemini-3.6-flash"`, `stream:true` | `200`, SSE `data:` чанки; первый контент ~1.37 с |
| Gateway tools Gemini | тот же запрос + `tools:[end_call]`, `tool_choice:"auto"` | `200`, `tool_calls:[{function:{name:"end_call",...}}]`; ~1.36 с |
| Reasoning budget | `max_tokens:20` без minimal | `content:""`, `reasoning_tokens:17` → **всегда** `reasoning_effort:"minimal"` и запас `max_tokens` |

Вывод: языковой контур (STT 32 языка → LLM → TTS 6 языков) технически работает на нашем ключе в μ-law 8k; главное — не потерять язык между STT и TTS и не отправить в Twilio 20-мс кадр в STT.
