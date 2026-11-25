# План (РЕАЛИЗОВАН): надёжность языка и TTS — 22.11.2026

> **Статус:** все 8 задач + финальная волна правок выполнены и задеплоены (`3077697`, затем `d6f3e59`).
> **Актуальное состояние:** `docs/voice-runtime.md`.
> **Полный текст:** `git show d6f3e59:docs/superpowers/plans/2026-11-22-voice-language-and-tts-reliability.md`
> **Дизайн:** `docs/superpowers/specs/2026-11-22-voice-language-and-tts-reliability-design.md` (архивная справка).

## Инварианты, которые реализованы

- `MIN_LANGUAGE_CONFIDENCE = 0.6`; язык ответа переключается только при `language_confidence >= 0.6`, иначе сохраняется предыдущий (на первой реплике — `greetingLanguage(languageCodes)`).
- `LANGUAGE_NAMES` расширена; `buildMessages()` даёт ровно одну инструкцию «Reply in <Language>», история 30 сообщений / 8000 символов, текущая UTC-дата и запрет заявлять «только один язык».
- STT получает `prompt` ≤1750, `language_codes` только если заполнены, `keyterms_prompt` ≤100/50, `previous_context_n_turns=1`.
- Ошибка TTS не убивает звонок: провайдер добавляется в `failedProviders`, кросс-провайдерный fallback, причина в логе `TTS runtime error: ...`; последняя линия защиты — AAI `en` с warning.
- Publish проверяет primary + все fallback LLM-модели и TTS до активации.
- Gateway `fallbackModelIds` ≤2, из whitelist, не равны primary; `circuitBreaker` 200/20; только для `llmMode="gateway"`.
- Real-time translation сознательно НЕ используется для управления репликами.

## Оставшиеся owner-gates (НЕ реализация)

1. **Task 5 Step 5** — реальный звонок с Gemini TTS: живой ключ/тир Google не проверен, все реальные звонки шли через AAI TTS-1.
2. **Task 8 Step 2** — точная последовательность EN → RU → EN → IT на одном номере; RU/AR через Gemini тоже не прогонялись.

## Наблюдение 25.11

Звонок `cmwvw6kep0001n62bimnebirx`: `it 0.415` / `de 0.320` отклонены, `es 0.838` / `de 0.951` приняты — gating работает. Но русское «до свидания» определено как `de 0.963` (уверенное ложное определение, порог не спасает) и после `end_call` прозвучал мусор из-за двойной озвучки. Оба дефекта — отдельный follow-up, к задачам этого плана отношения не имеют.
