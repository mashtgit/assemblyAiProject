# FAQ — CallMax Voice Stack

## Какой голосовой стек используется?

Twilio Media Streams → AssemblyAI STT `assemblyai-stt-3-7-realtime-agent` → LLM Gateway (default `gemini-3.6-flash`) или custom OpenAI-compatible LLM → TTS.

Voice Agent API (speech-to-speech) **retired and removed**. Единственный путь — BYO-каскад выше; откат — `git revert` + redeploy.

## Какие LLM можно выбрать?

- **`gateway`** — AssemblyAI LLM Gateway, default `gemini-3.6-flash`; авторизация — AssemblyAI key (raw, без `Bearer`).
- **`custom`** — любой OpenAI-compatible endpoint (OpenRouter и т.п.); ключ хранится encrypted в `ExternalLlmModel`, авторизация — `Bearer`.

`managed` удалён: AssemblyAI больше не управляет LLM внутри Voice Agent API.

## Как работает TTS?

- **Default:** `assemblyai-tts-1` — EN/ES/DE/FR/IT/PT. `language` задаётся на WebSocket-сессию; для смены языка внутри звонка открывается сессия на язык.
- **Custom:** Gemini `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts` — 130 языков, авто-определение языка, `audio/mulaw` 8 kHz. Это платформенная модель CallMax: ключ один, лежит в Railway, клиенты выбирают готовую модель из списка.
- `Agent.voice = null` = Auto: для AAI — голос по умолчанию для языка; для Gemini — `Kore`.
- Голоса провайдеров не смешиваются: AAI `aai-*` нельзя отправлять в Gemini, Gemini-имена — в AAI.

## Как определяется язык ответа?

STT работает с `language_detection=true` и определяет любой язык без `language_codes`-стеринга. Язык ответа берётся из последней финальной реплики, если он входит в поддерживаемый набор агента (`Agent.languageCodes`; пусто = все). Неподдерживаемый язык → ответ на English. Короткая/неясная речь с низкой уверенностью → агент просит повторить. В LLM добавляется per-turn инструкция с подсказкой языка, целевым языком, списком поддерживаемых и этими правилами.

AAI TTS не поддерживает RU/AR. Если у агента есть custom Gemini TTS — используется он; иначе English fallback + warning в логе.

## Где хранятся ключи?

Twilio- и LLM-ключи — AES-256-GCM в БД (`SESSION_SECRET`), наружу отдаётся только `last4`. Gemini TTS — платформенный: один секрет `GEMINI_PLATFORM_API` в Railway (в БД и в ответах API его нет). Gemini TTS `gemini-3.8-flash-tts` на Gemini Enterprise Agent Platform (Vertex AI), `generateContent`/`streamGenerateContent`, **без API-ключа**: `GEMINI_PLATFORM_API` = single-line **JSON сервисного аккаунта** (`private_key`, `client_email`, `project_id`, ...; `roles/aiplatform.user`, `aiplatform.googleapis.com`, OAuth `cloud-platform`, location `global`/`us`/`eu`); имя `GEMINI_PLATFORM_API`, не `GCP_CREDENTIALS`. Bare API-ключ поддержан только legacy-веткой Gemini API `x-goog-api-key`. Клиентских TTS-ключей нет.

## Что с записью и транскрипцией?

Запись (`callmax-rec`) и batch-транскрипция (`callmax-trx`) — на стороне Twilio, каскад их не меняет. Каналы: 1=customer, 2=agent. Живой STT — отдельный поток, не источник истины для Analytics.

## Где цены?

Не хардкодить: смотреть актуальные AssemblyAI pricing и Twilio pricing. Старая цена Voice Agent API `$4.50/hr` к каскаду не применяется.

## Ссылки

- План: `docs/superpowers/plans/2026-11-18-voice-cascade-and-tts-config.md`
- Стратегия: `docs/research/2026-11-18-voice-stack-migration-strategy.md`
- AssemblyAI docs: https://www.assemblyai.com/docs
