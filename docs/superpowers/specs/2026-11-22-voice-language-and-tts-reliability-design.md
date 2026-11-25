# Дизайн (архив): надёжность языка и TTS — 22.11.2026

> **Статус:** решения реализованы; актуальное поведение — `docs/voice-runtime.md`.
> **Полный текст:** `git show d6f3e59:docs/superpowers/specs/2026-11-22-voice-language-and-tts-reliability-design.md`

## Суть

Три наблюдавшихся отказа (случайный язык на коротких фразах, галиматица TTS, `duration 0` при ошибке Gemini) привели к трём решениям: per-turn язык с confidence-gating, TTS-ошибка не завершает звонок, publish проверяет LLM и TTS заранее. Плюс fallback-модели Gateway в конфигураторе.

## Ключевые инварианты

- Чистая `chooseLanguage(previous, detected, confidence, default)`: принять только при `confidence >= 0.6`; 32+ кода LANGUAGE_NAMES.
- Одна языковая инструкция в system prompt; история 30/8000; прерванный ответ оставляет маркер `(answer interrupted)`, но не уходит в TTS.
- STT: `previous_context_n_turns=1`, `prompt` ≤1750, steering только при непустых `languageCodes`.
- TTS: `failedProviders`, кросс-провайдерный fallback, причина в тексте лога; последняя линия — AAI `en` с warning.
- Publish: primary + все fallbacks, TTS probe с реальными голосом/языком.
- Gateway fallbacks ≤2, whitelist, != primary, circuit breaker только при наличии fallback.
- Non-goal: Real-time translation не используется для управления репликами.

## Граница дизайна, найденная 25.11

`de 0.963` на русском «до свидания» — уверенное ложное определение: порог 0.6 от него не защищает. Это качество входа STT, а не баг gating. Двойная озвучка при `end_call` — отдельный дефект tool-call в `voice/byoBridge.ts`. Оба — новый follow-up, не переоткрытие задач 22.11.
