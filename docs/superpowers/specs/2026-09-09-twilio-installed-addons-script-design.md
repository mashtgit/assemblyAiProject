# Twilio Installed Add-ons listing script

## Goal

Добавить небольшой ESM-скрипт, который получает список установленных Twilio Marketplace Add-ons и выводит полный JSON-ответ API.

## Scope

- Файл: `scripts/list-installed-addons.mjs`.
- Запрос: `GET https://marketplace.twilio.com/v1/InstalledAddOns`.
- Авторизация: HTTP Basic Auth из `TWILIO_ACCOUNT_SID` и `TWILIO_AUTH_TOKEN`.
- Источник учётных данных: переменные окружения, затем `backend/.env`.
- Вывод: отформатированный JSON ответа в `stdout`.
- Ошибки: HTTP-статус и JSON ошибки в `stderr`, код завершения `1`.

## Implementation notes

- Использовать встроенные Node.js `fetch`, `Buffer` и `readFileSync`; новые зависимости не добавлять.
- Повторить уже существующий в `scripts/` способ чтения `backend/.env`.
- Не выводить SID, token или заголовок Authorization в логах.
- Не добавлять пагинацию и фильтрацию: запрос должен соответствовать переданному curl-примеру.

## Verification

1. `node --check scripts/list-installed-addons.mjs`
2. `node scripts/list-installed-addons.mjs`

## Reference

https://www.twilio.com/docs/marketplace/api/installed-add-ons#list-multiple-installed-add-ons
