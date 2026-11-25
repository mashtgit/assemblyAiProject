# План (ЗАКРЫТ): BYO cutover и удаление legacy — 25.11.2026

> **Статус:** 6 задач выполнены через SDD, задеплоены коммитом `d6f3e59`; реальный звонок владельца подтверждён. План закрыт.
> **Актуальное состояние:** `docs/voice-runtime.md`.
> **Полный текст:** `git show d6f3e59:docs/superpowers/plans/2026-11-25-voice-cutover-and-legacy-removal.md`

## Результат

- Удалены `VOICE_ENGINE`, `Agent.voiceEngine`, `assemblyAgentId`, inline legacy-мост, `assemblyai/client.ts`, remote delete/publish-ветки, 4 legacy-скрипта. Prisma-миграция `20261125_drop_legacy_voice` дропнула колонки.
- `publishedConfig`/`publishedAt` и JSON-просмотр в UI сохранены по решению владельца; из снапшота убран только `voiceEngine`. `Call.assemblySessionId` и `END_CALL_TOOL` сохранены.
- Найден и исправлен Critical: media-stream `ensureSetup()` и запись статуса звонка теперь требуют аутентифицированного `start` + подписанного token.
- Верификация: backend 41 файл / 376 тестов, frontend 4 файла / 20 тестов, `tsc` и сборки зелёные. Railway deploy `cd09a429` SUCCESS; `/healthz` 200; миграция применена в проде 08:24 UTC, legacy-колонок нет.

## Откат

Code = `git revert` + redeploy; DB = восстановление из бэкапа до повторного деплоя. `VOICE_ENGINE`-kill switch больше не существует.

## Не входит в этот план

Два новых дефекта звонка 25.11 — ложное `de 0.963` на кириллице и двойная озвучка при `end_call` (`voice/byoBridge.ts:360-364,412-414`) — вынесены в отдельный follow-up. Owner-gates плана 22.11 тоже остаются отдельными задачами.
