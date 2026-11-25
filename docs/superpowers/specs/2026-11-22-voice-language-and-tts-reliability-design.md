# Дизайн: надёжное определение языка и устойчивость голосового каскада

> Дата: 2026-11-22. Статус: решение принято владельцем («решай всё сам»).
> Область: `backend/src/voice/**`, `backend/src/routes/agents.routes.ts`, `frontend/src/**/Agents.tsx`, Prisma `Agent`.

## Зачем (факты, а не предположения)

Три real-call прогона 2026-11-21 показали два разных отказа.

1. **Звонки 11:11 и 11:24 (AAI TTS).** Агент отвечал на случайном языке («Hola, soy Ana»,
   «Buongiorno. Sono Ana»), затем производил бессмысленный текст («Mammo mo mo doski»,
   «S t d s t m 1 t 1 t»). Причины в коде:
   - `aaiStt.ts` получает `language_code`, но **выбрасывает `language_confidence`**;
     `byoBridge.onTurn` без порога перезаписывает `currentLanguage` каждой финальной репликой —
     короткое «Hello»/«Aló» даёт случайный код языка.
   - `messages.ts` добавляет `The caller is speaking X. Reply in X.`, что конфликтует с
     системным промптом агента `Always respond in the client's language`.
   - `language.ts` знает только ~15 кодов; остальные из 32 поддерживаемых STT превращаются
     в «English» — LLM получает ложную подсказку.
   - Для языков вне six AAI TTS `ttsCandidates` молча подменяет TTS на английский;
     голос `aai-mary` читает русский/арабский текст английскими фонетиками.
   - У агента `languageCodes: []`, `keyterms: []`, `prompt` не задаётся — steering нет.
   - Доки AssemblyAI предупреждают: при 3+ языках `agent_context` + автоперенос 5 turn’ов
     может сдвинуть модель от транскрипции к переводу (петля обратной связи).

2. **Звонок 12:11 (Gemini TTS).** Логи Railway: `byo bridge started` → `TTS runtime error` →
   `byo bridge teardown` в ту же миллисекунду → Twilio `completed`, duration 0.
   `GEMINI_PLATFORM_API` на Railway **установлен**; модель `gemini-3.8-flash-tts` существует
   (GA 22.09.2026); формат запроса совпадает с живой документацией Google. Значит запрос
   отклонён Google (тир/ключ/квота), а наш код **убивает звонок при первой же ошибке TTS**;
   причина ошибки лежит в структурированном поле `err`, которое простой просмотр логов не показывает.

## Цели

- G1. Язык каждой входящей фразы определяется STT и доставляется LLM как факт; ложные
  короткие детекции не меняют язык ответа.
- G2. Агент держит полный контекст звонка (все реплики) и передаёт его в LLM.
- G3. Ошибка TTS не приводит к мгновенному «completed / duration 0»; причина ошибки видна в логе.
- G4. В конфигураторе выбираются fallback-модели LLM; при отказе основной модели звонок не немеет.
- G5. Publish проверяет LLM и TTS до включения агента, а не во время первого звонка.

## Non-goals / anti-goals

- Не используем AssemblyAI **Real-time translation** для управления репликами: он меняет текст
  и добавляет задержку. Документируем как опцию только для побочного перевода транскрипта.
- Не добавляем Pipecat/LiveKit, второй рантайм или новый TTS-провайдер.
- Не «фиксируем» язык всего звонка принудительно: пользователь прямо хочет распознавание **каждой фразы**.
  Делаем per-turn язык, но с confidence-порогом.
- Не меняем voice pipeline агента Анны принудительно; сначала чиним наблюдаемую ошибку Gemini.

## Ограничения

- STT: `assemblyai-stt-3-7-realtime-agent`, `encoding=pcm_mulaw`, `sample_rate=8000`,
  чанки 100 мс (Twilio 20 мс × 5). `language_codes` — максимум 10 ISO‑639‑1.
- `keyterms_prompt`: ≤100 TERM, ≤50 символов; `prompt` (streaming) ≤1750 символов.
- `agent_context`: ≤1750 символов; авто-перенос предыдущих finalized turn’ов, по умолчанию 5.
- LLM Gateway: `fallbacks` — массив `{model}`, `fallback_config.depth` ≤ 2; circuit breaker
  требует хотя бы одного fallback.
- Node `fetch` (undici) уже пулит соединения — отдельная работа по keep-alive не нужна.

## Решения (мои — пользователь делегировал выбор)

1. **Per-turn язык с gating.** В `SttTurn` добавляем `languageConfidence`. Новая чистая функция
   `chooseLanguage(previous, detected, confidence, defaultCode)` в `voice/language.ts`:
   принимаем обнаруженный код только при `confidence >= 0.6`, иначе сохраняем предыдущий
   (или `defaultCode` на первой реплике). Порог — константа `MIN_LANGUAGE_CONFIDENCE = 0.6`.
   Каждый final turn логирует `language_code` + `language_confidence` + принятое решение.
2. **Карта языков.** `LANGUAGE_NAMES` дополняется до всех 32 кодов STT плюс часто встречающиеся
   (`cs`, `sk`, `sr`, `uk`, `he`, `fa`, `ro`, `sv`, `vi`, `ur`, …). Неизвестный код →
   «English» по-прежнему, но такие коды теперь логируются как warning.
3. **Единая языковая инструкция.** `buildMessages` оставляет одну авторитетную строку
   `The caller is speaking {Language}. Reply in {Language}.`; в системный промпт агента
   вносим правку (конфиг Анны): убрать дублирующую «Always respond in the client's language»,
   чтобы не было двух источников истины.
4. **STT контекст.** `connectStt` получает `prompt` (описание звонка на основе systemPrompt/
   домена и ожидаемых языков), шлёт его как query-параметр и умеет обновлять через
   `UpdateConfiguration`. `language_codes` шлём только если агент явно его заполнил.
5. **История звонка.** `MAX_HISTORY_MESSAGES` 20 → 30, `MAX_HISTORY_CHARS` 6000 → 8000.
   При прерванном ответе (нет готового assistant-сообщения) оставляем user-реплику, но
   дописываем короткий assistant-маркер, чтобы не было двух user подряд.
6. **TTS устойчивость.** `handleTtsError` больше **не вызывает `teardown`**: помечаем провайдера
   как failed, чистим кеш его сессий, логируем причину, при следующем `ttsFor` исключаем его из
   кандидатов и уходим в кросс-провайдерный fallback. Если живых провайдеров нет —
   AAI `en` с явным warning, но звонок продолжается. Сообщение об ошибке Gemini содержит
   `status` и тело ответа в самом тексте `Error`, чтобы Railway показывал причину.
7. **Publish-пробы.** Аналогично `verifyGatewayLlmAccess`: `verifyTtsAccess` для выбранного
   провайдера (Gemini — тестовый interaction; AAI — открытие WS) вызывается в Publish и
   падает с внятным сообщением. Fallback-модели LLM проверяются той же probe-функцией.
8. **Fallback-модели в UI.** Добавляем `Agent.fallbackModelIds String[]` + миграцию,
   валидацию (только из whitelist, != primary, ≤2), передачу `fallbacks` в `streamChat`
   и multi-select в конфигураторе. Circuit breaker — опциональный флаг агента
   (по умолчанию выключен), включается только при наличии ≥1 fallback.
9. **Latency.** Ничего не меняем: `reasoning_effort: "minimal"` уже стоит, undici пулит.
   В плане — только замер EOT→первый звук на реальных звонках.

## Уточнения после builder-check

- Первая реплика при отсутствии confident-кода использует `greetingLanguage(agent.languageCodes)`, а не хардкод `en`.
- При прерванном ответе в `history` добавляется маркер `(answer interrupted)` — в TTS он не попадает.
- `ttsCandidates` получает `excludedProviders`; текущая реплика после TTS-ошибки не пересинтезируется, восстановление — на следующем `ttsFor`.
- `verifyGatewayLlmAccess` проверяет все переданные модели (primary + fallbacks), а не только первую.
- Fallback-модели и circuit breaker — только для `llmMode === "gateway"`; для custom-провайдера поле в UI скрыто.
- `Agent.circuitBreaker Boolean @default(false)` добавляется вместе с `fallbackModelIds`.
- Latency замеряется по уже существующему логу `eotToFirstMediaMs`; код не меняется.
- Живые доки подтвердили `Turn.language_confidence` и обновление `prompt` через `UpdateConfiguration`.

## Наблюдение после cutover 25.11 (граница текущего дизайна)

- Звонок `cmwvw6kep0001n62bimnebirx`: `it 0.415` / `de 0.320` отклонены, `es 0.838` / `de 0.951` приняты — gating работает. Но короткое русское «Хорошо, до свидания.» определено как `de 0.963`: уверенное ложное определение, которое порог `MIN_LANGUAGE_CONFIDENCE` не отсекает. Это не баг gating-функции, а качество входа STT; повторной реализации Task 1–4 не требуется.
- После `end_call` услышан мусор: текст, который модель выдала до tool-вызова, уже отправлен в TTS (`voice/byoBridge.ts:360-364`), затем озвучен `localizedGoodbye` (`:412-414`). Это отдельный дефект обработки tool-call, не связанный с confidence-gating.
- Оба пункта выносятся в новый follow-up; в планы 18.11 и 22.11 они не добавляются, чтобы не дублировать закрытые задачи.

## Внешние шаги (не код)

- Проверить ключ `GEMINI_PLATFORM_API`: нужен проект Google с включённым Generative Language API
  и доступом к `gemini-3.8-flash-tts` (paid tier). Точный HTTP-код снимаем после п.6.
- Починить системный промпт Анны (убрать конфликтующую строку) после подтверждения G1.
