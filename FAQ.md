# FAQ — CallMax Voice Stack

## Какой голосовой стек используется?

Twilio Media Streams → AssemblyAI STT `assemblyai-stt-3-7-realtime-agent` → LLM Gateway (default `gemini-3.6-flash`) или custom OpenAI-compatible LLM → TTS.

Voice Agent API (speech-to-speech) **retired and removed**. Единственный путь — BYO-каскад выше; откат — `git revert` + redeploy.

## Какие LLM можно выбрать?

- **`gateway`** — AssemblyAI LLM Gateway, default `gemini-3.6-flash`; авторизация — AssemblyAI key (raw, без `Bearer`).
- **`custom`** — любой OpenAI-compatible endpoint (OpenRouter и т.п.); ключ хранится encrypted в `ExternalLlmModel`, авторизация — `Bearer`.

`managed` удалён: AssemblyAI больше не управляет LLM внутри Voice Agent API.

## Как работает TTS?

- **Default (pipeline 1):** `assemblyai-tts-1` — EN/ES/DE/FR/IT/PT. `language` задаётся на WebSocket-сессию; для смены языка внутри звонка открывается сессия на язык. Модель ставит в начале ответа тег `[en]`/`[es]`/`[de]`/`[fr]`/`[it]`/`[pt]`; мост снимает тег и открывает сессию на объявленном языке. Язык вне шести → модель отвечает по-английски, без «каши».
- **Custom (pipeline 2):** Gemini `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts` — 132 языка, язык берётся из текста, `AUDIO_MULAW` 8 kHz. Платформенная модель CallMax: один секрет в Railway, клиенты выбирают готовую модель из списка. Архитектура рассчитана на добавление других провайдеров в custom TTS.
- Голос хранится per pipeline в `Agent.ttsVoices[id]` (Auto = `null`): для AAI — голос по умолчанию для языка, для Gemini — `Kore`. `Agent.voice` удалён.
- Голоса провайдеров не смешиваются: AAI `aai-*` нельзя отправлять в Gemini, Gemini-имена — в AAI. Кросс-провайдерный fallback выключен по умолчанию (включается парой `allowCrossProviderFallback` + `fallbackPipelineId`).

## Как определяется язык ответа?

STT работает с `language_detection=true`; `language_codes` отправляются только если заданы у агента. Wrong label с противоречащей письменностью исправляется (`detectScript`: кириллица→ru, арабский→ar и т.д.; латиница не различается). **Pipeline 1:** системный промпт ограничивает вывод LLM шестью языками и требует ведущий тег языка; STT/LLM/сессия TTS синхронизируются через этот тег. Короткая/неясная речь → агент просит повторить. **Pipeline 2:** Gemini сам determines язык из текста, тег не используется.

AAI TTS не поддерживает RU/AR — для pipeline 1 это осознанный английский ответ. Если нужен ответ на русском/любом другом языке, используйте custom Gemini pipeline.

## Где хранятся ключи?

Twilio- и LLM-ключи — AES-256-GCM в БД (`SESSION_SECRET`), наружу отдаётся только `last4`. Gemini TTS — платформенный: один секрет `GEMINI_PLATFORM_API` в Railway (в БД и в ответах API его нет). Gemini TTS `gemini-3.8-flash-tts` на Gemini Enterprise Agent Platform (Vertex AI), `generateContent`/`streamGenerateContent`, **без API-ключа**: `GEMINI_PLATFORM_API` = single-line **JSON сервисного аккаунта** (`private_key`, `client_email`, `project_id`, ...; `roles/aiplatform.user`, `aiplatform.googleapis.com`, OAuth `cloud-platform`, location `global`/`us`/`eu`); имя `GEMINI_PLATFORM_API`, не `GCP_CREDENTIALS`. Bare API-ключ поддержан только legacy-веткой Gemini API `x-goog-api-key`. Клиентских TTS-ключей нет.

## Что с записью и транскрипцией?

Запись (`callmax-rec`) и batch-транскрипция (`callmax-trx`) — на стороне Twilio, каскад их не меняет. Каналы: 1=customer, 2=agent. Живой STT — отдельный поток, не источник истины для Analytics.

## Где цены?

Не хардкодить: смотреть актуальные AssemblyAI pricing и Twilio pricing. Старая цена Voice Agent API `$4.50/hr` к каскаду не применяется.

## Ссылки

- Актуальная справка: `docs/voice-runtime.md` (исторические планы удалены, полные тексты — в git history)
- Стратегия: `docs/research/2026-11-18-voice-stack-migration-strategy.md`
- AssemblyAI docs: https://www.assemblyai.com/docs
