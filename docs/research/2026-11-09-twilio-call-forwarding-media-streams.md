# Twilio: переадресация мобильного номера → Media Streams — разбор инцидента

**Дата:** 2026-11-09
**Сценарий:** inbound «Main» — реальный мобильный номер клиента (+995…) переадресован оператором на Twilio-номер Callmax (+14143386255), который должен отвечать AI-агентом через Media Streams.

---

## TL;DR

1. **Переадресация работает.** Звонок с мобильного дошёл до Twilio-номера `+14143386255` и до нашего webhook `POST /twilio/voice` (лог `twilio voice incoming`, `CallSid` есть, `Direction=inbound`).
2. **Робот «…contact support» — это наш собственный ответ**, а не Twilio. В коде: `<Say>Agent not configured. Please contact support.</Say><Hangup/>` (`backend/src/routes/twilioMedia.routes.ts:185`).
3. **Причина:** в БД нет строки `PhoneNumber` для `+14143386255`, и ни один агент не привязан (`defaultNumberId = null`). Резолвер вернул `pn: null, agentId: null` → ветка «no agent».
4. **Утверждение «Media Streams не поддерживает call forwarding, только через TwiML App» — неверно.** Media Streams — это обычный TwiML (`<Connect><Stream>`), который возвращает любой Voice URL. TwiML App не требуется. У номера `voice_url` указывает на наш backend, `voice_application_sid` пуст — и звонок до нас дошёл.

---

## Доказательства

### 1. Логи Railway (deploy logs)

Звонок 2026-11-09 08:26:50Z (и повторные в 08:27, 09:01, 09:02):

```json
{"message":"twilio voice incoming","to":"+14143386255","from":"+995599277405",
 "body":{"AccountSid":"AC59c1af8b61013af6e167f5cc01ec370d","CallSid":"CA194d95995840ac37c7e00ef13f2a8d74",
         "Direction":"inbound","From":"+995599277405","To":"+14143386255",
         "FromCountry":"GE","ToCountry":"US"},
 "headers":{"x-twilio-service-flow-event":"...twiml_fetch...success...transfer_type=call_transfer_url"}}

{"message":"twilio voice lookup","to":"+14143386255","from":"+995599277405",
 "pn":null,"agentId":null,"assemblyId":null}

{"message":"twilio voice no agent","to":"+14143386255","pnId":null,"agentFound":false}
```

Вывод: звонок дошёл до Twilio и Twilio успешно забрал TwiML с нашего URL. Проблема не в транспорте и не в переадресации.

### 2. Конфиг Twilio-номера (API, аккаунт Callmax `AC59c1af…`)

```
phone_number          +14143386255
sid                   PN620cf2a6d6d38e963e545e33b80c35e3
voice_url             https://backend-callmax-env.up.railway.app/twilio/voice
voice_method          POST
voice_application_sid ""            ← TwiML App НЕ используется
voice_fallback_url    ""
status_callback       https://backend-callmax-env.up.railway.app/twilio/status
capabilities.voice    true
```

### 3. Состояние БД (prod)

Пользователь `arrlekinno@gmail.com` (`cmtq0ozww0000lc0p6jhmesx0`):

| Агент | status | assemblyAgentId | defaultNumberId | clientNumber |
|---|---|---|---|---|
| `alpina` | active | `agent_0f226f…` (published) | **null** | `+995599230274` |
| `sss` | active | `agent_d8dfd0…` (published) | **null** | null |

`PhoneNumber`: только `+12295302902` (own_twilio). **Строки для `+14143386255` нет.**

`SaasNumber`: `+14143386255`, status `assigned`, assignedUserId = этот пользователь, id `sn_test_123456789` (тестовая seed-строка, отредактированная вручную).

Итог: пул-номер «назначен» в таблице пула, но **рабочей строки `PhoneNumber` нет** — приложение не может связать `To` с агентом.

---

## Как inbound реально маршрутизируется в коде

`POST /twilio/voice` (`backend/src/routes/twilioMedia.routes.ts:115+`):

1. Ищет `PhoneNumber` по `To` (`to = +14143386255`).
2. Если нашёл — ищет агента: `defaultNumberId = pn.id`, `status = active`, `assemblyAgentId != null`.
3. Если агент не найден — берёт **любого** active+published агента этого пользователя (ordered by `updatedAt desc`).
4. Если `pn` не найден — пробует lookup по `From` (для outbound-теста).
5. Если агент не найден — отвечает `<Say>Agent not configured. Please contact support.</Say><Hangup/>`.

Важные следствия:

- `agent.clientNumber` — **только информационное поле** «Main»-сценария; в маршрутизации оно не участвует. Переадресацию настраивает оператор на телефоне (GSM-коды), приложение её не выполняет.
- Пул-номер превращается в рабочую строку `PhoneNumber` только через `POST /api/saas-numbers/:id/assign` (в UI: выбрать номер в дропдауне **Forward number** → **Save**). Ручная правка `SaasNumber` в БД этого не делает.
- Если номер создать, но не привязать, сработает fallback «любой active+published агент» — ответит `sss` (последний обновлённый), а не `alpina`. Поэтому привязка `defaultNumberId` обязательна.

---

## Почему утверждение про TwiML App неверно

- **IncomingPhoneNumber precedence:** если задан `voice_application_sid`, Twilio игнорирует `voice_url`; если задан `trunk_sid` — игнорирует и URL, и Application. У нас `voice_application_sid` пуст → используется `voice_url`. ([IncomingPhoneNumber API](https://www.twilio.com/docs/phone-numbers/api/incomingphonenumber-resource))
- **Media Streams не требует TwiML App.** `<Connect><Stream>` — обычный TwiML, запускается из любого webhook / TwiML Bin / Function. Для inbound звонков TwiML App вообще не обязателен (это требование для outbound Voice SDK). ([Media Streams](https://www.twilio.com/docs/voice/media-streams), [`<Stream>`](https://www.twilio.com/docs/voice/twiml/stream), [Voice SDK](https://www.twilio.com/docs/voice/sdks))
- **«Call forwarding» в этом сценарии — не функция Twilio.** Переадресацию делает оператор (GSM `*21*` и т.п.); Twilio видит её как обычный inbound PSTN-звонок. Twilio документирует `ForwardedFrom`/`CallToken` для переадресованных звонков, но не все операторы их передают. ([TwiML request params](https://www.twilio.com/docs/voice/twiml), [SHAKEN/STIR](https://www.twilio.com/docs/voice/trusted-calling-with-shakenstir))
- **`<Connect><Stream>` блокирует последующий TwiML** (нельзя после него поставить `<Dial>` и ждать выполнения). Но у нас `<Dial>` и не используется: переадресация происходит до Twilio. ([`<Connect>`](https://www.twilio.com/docs/voice/twiml/connect))

Точная формулировка: «Media Streams не поддерживает переадресацию» — **ложь**. Правильно: «Media Streams запускается TwiML-ответом на inbound-звонок; неважно, пришёл ли звонок напрямую или через переадресацию оператора».

---

## Фикс (немедленный)

1. Dashboard → **Agents** → Edit `alpina` (или нужного агента) → вкладка **Main**.
2. В **Forward number (Callmax pool)** выбрать `+14143386255` — это вызовет `assign`, создаст строку `PhoneNumber` (source `callmax`, `saasNumberId`) и подставит `defaultNumberId`.
3. **Save**.
4. Проверить: `PhoneNumber(+14143386255)` существует; `agent.defaultNumberId` = его id; агент `active` + `assemblyAgentId` есть.
5. Позвонить снова. Ожидаемо: `twilio voice lookup` с `pn != null, agentId != null` → media stream → AssemblyAI agent.

Если `assign` падает — в UI будет ошибка (`pool_not_configured` / `not_in_account` / `twilio_error`). Альтернатива: выполнить тот же assign через API/скрипт.

> Publish заново не нужен: `defaultNumberId`/`clientNumber` — это маршрутизация в нашей БД, а не конфиг AssemblyAI-агента.

---

## Нюансы и риски

- **Сообщение «Agent not configured. Please contact support.»** звучит как ответ Twilio и вводит в заблуждение. Можно заменить на нейтральное («This number is not linked to an agent») или добавить в лог `to` + причину — но это не блокер.
- **Carrier voicemail:** если оператор отвечает до переадресации, звонок до Twilio не дойдёт. В этом инциденте дошёл — не проблема.
- **Caller ID:** в логе `From = +995599277405` (номер звонившего), т.е. оператор передал исходный caller ID. Это не гарантия для всех операторов.
- **Пул-номер** `+14143386255` — тестовая строка `sn_test_123456789`, вставленная вручную. Стоит завести нормальную запись пула и не редактировать БД напрямую.
- **Два опубликованных агента** у пользователя: без явной привязки fallback выберет `sss`, а не `alpina`.
- **Альтернативы carrier-forwarding** (если нужна большая надёжность): port-in номера в Twilio, Elastic SIP Trunking, BYOC. Для текущей задачи не требуются.

---

## Источники

- https://www.twilio.com/docs/phone-numbers/api/incomingphonenumber-resource — `voice_url`, `voice_application_sid`, `trunk_sid` precedence
- https://www.twilio.com/docs/usage/api/applications — TwiML App
- https://www.twilio.com/docs/global-infrastructure/inbound-call-processing — inbound pipeline
- https://www.twilio.com/docs/voice/media-streams — Media Streams overview
- https://www.twilio.com/docs/voice/twiml/stream — `<Stream>` / `<Connect><Stream>` blocking
- https://www.twilio.com/docs/voice/twiml/connect — `<Connect>`
- https://www.twilio.com/docs/voice/twiml — `ForwardedFrom`, `CallToken`
- https://www.twilio.com/docs/voice/trusted-calling-with-shakenstir — forwarding + SHAKEN/STIR
- https://www.twilio.com/docs/voice/twiml/dial — `<Dial>`
- https://www.twilio.com/docs/voice/sdks — TwiML App required for outbound, not inbound
- https://www.twilio.com/docs/usage/security/availability-reliability — fallback URL / default error messages
- https://www.twilio.com/docs/usage/trials — trial restrictions (outbound)
- https://www.twilio.com/docs/phone-numbers/port-in — porting
- https://www.twilio.com/docs/voice/bring-your-own-carrier-byoc — BYOC
- https://www.twilio.com/docs/sip-trunking — Elastic SIP Trunking
