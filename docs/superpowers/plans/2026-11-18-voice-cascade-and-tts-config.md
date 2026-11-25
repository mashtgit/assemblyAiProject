# План (ЗАКРЫТ): каскадный голосовой стек + TTS-конфиги — 18.11.2026

> **Статус:** фазы 0–5 реализованы и задеплоены; план закрыт 25.11.2026.
> **Актуальное состояние:** `docs/voice-runtime.md` — единственная точная точка истины.
> **Полный текст плана:** `git show d6f3e59:docs/superpowers/plans/2026-11-18-voice-cascade-and-tts-config.md`

## Что было сделано

- Свой каскад в backend: Twilio Media Streams → STT `assemblyai-stt-3-7-realtime-agent` (`pcm_mulaw`/8000, `mode=balanced`) → LLM Gateway (`gemini-3.6-flash`) или custom OpenAI-compatible → TTS → Twilio media. Транскодинга нет, Twilio-чанки 20 мс буферизуются в 100 мс.
- TTS: platform default `assemblyai-tts-1` (en/es/de/fr/it/pt) и platform Gemini `gemini-3.8-flash-tts`; ключ только в Railway `GEMINI_PLATFORM_API`, в БД/API его нет. `TtsConfig` — глобальный реестр, CRUD админский, tenants только читают.
- `Agent`: `ttsConfigId`, `voice` (nullable = Auto), `languageCodes`, `keyterms`, `fallbackModelIds`, `circuitBreaker`; `managed` удалён, publish — локальный snapshot без ключей (`publishedConfig`).
- Named tool `end_call`, barge-in через `SpeechStarted` → Twilio `clear` + TTS cancel + LLM abort, подтверждение playback через Twilio `mark`, max duration и idempotent teardown.
- Legacy Voice Agent API полностью удалён в фазах 4–5: `VOICE_ENGINE`, `Agent.voiceEngine`, `assemblyAgentId`, inline-мост, `assemblyai/client.ts`, remote CRUD, 4 legacy-скрипта. Миграция `20261125_drop_legacy_voice` дропнула колонки в проде 25.11.

## Принятые отклонения и решения, которые нельзя «переиграть»

- Отдельного `tts/types.ts` нет — используется union `AaiTts | GeminiTts`.
- `Call.assemblySessionId` сохраняется: BYO пишет туда STT `Begin.id`.
- `END_CALL_TOOL` живёт в `voice/llm/tools.ts`, не в удалённом `assemblyai/client.ts`.
- Откат: code = `git revert` + redeploy; DB = восстановление из бэкапа до повторного деплоя (одного revert недостаточно после дропa колонок).

## Проверки

- Деплой `d6f3e59` / Railway `cd09a429` SUCCESS; `/healthz` 200; 376 backend + 20 frontend тестов, сборки зелёные.
- Реальный звонок 25.11 подтвердил приветствие, `end_call`, запись, задержки 1.27–1.75 с.
- Owner-gates, перенесённые в план 22.11: живой Gemini TTS и последовательность EN → RU → EN → IT.

Новые дефекты этого звонка (ложное `de 0.963` на русском и двойная озвучка при `end_call`) вынесены в отдельный follow-up — не дублировать закрытые задачи.
