# План: сценарии подключения номера в конструкторе агента (Twilio / Main) + структура «Agents»

Дата: 2026-11-08 • Репозиторий: C:\Users\gel\Documents\assemblyai (callmax SaaS)

## Цель

1. В конструкторе агента (/dashboard/agents) выбрать тип звонков: **inbound / outbound**.
2. Inbound — рабочий, два сценария подключения номера:
   - **«Your Twilio»** — клиент вводит свой Twilio SID + Auth Token + номер (логика уже есть в Numbers.tsx, переносится).
   - **«Main»** — клиент указывает свой **реальный** номер и выбирает **Forward Number** из пула callmax (пул принадлежит приложению, 1 номер = 1 клиент); переадресацию клиент включает кодом оператора на своём телефоне; проверка — тестовый звонок пользователя (агент ответил = переадресация работает).
3. Outbound — **только визуал** (селектор исходящего номера: свой Twilio или номер callmax), реальный обзвон отложен (outbound: postponed).
4. Структура: /dashboard/inbound → /dashboard/agents («Agents»), удалить /dashboard/outbound, страница /dashboard/numbers → только список.

## Изученные механизмы (факты из кода, на которые опирается план)

| Механизм | Где | Что важно |
|---|---|---|
| БД | backend/prisma/schema.prisma | Agent.direction **уже есть** (default "inbound"; UI/API не используют); PhoneNumber: userId+phoneNumber unique, twilioSid unique глобально, FK twilioAccountId nullable |
| Креды по номеру | backend/src/twilio/resolveCreds.ts | resolveCredsForNumber() — creds из TwilioAccount номера, иначе **legacy-fallback: первый TwilioAccount юзера**; lookupAuthTokenByAccountSid() — глобальный поиск по AccountSid (используется webhook'ом) |
| Webhook входящего | backend/src/routes/twilioMedia.routes.ts | /twilio/voice: подпись Twilio проверяется по AccountSid из body через lookupAuthTokenByAccountSid → **для пул-номера callmax вернёт null → 403**; далее PhoneNumber ищется по To, агент — по defaultNumberId + active + assemblyAgentId (fallback: активный агент юзера); busy-check → reserve; Call создаётся по CallSid; запись через resolveCredsForNumber; мост /media-stream ↔ AssemblyAI Voice Agent (pcmu, agent_id) |
| Добавление номера | POST /api/phone-numbers (backend/src/routes/twilio.routes.ts) | live-check кредов → findIncomingPhoneNumber → foreign-webhook-guard → updateIncomingPhoneNumber (ставит buildVoiceUrl/buildStatusUrl) → upsert TwilioAccount + create PhoneNumber. Переиспользуем для пул-номеров с env-кредами |
| Вебхуки | backend/src/twilio/webhooks.ts | buildVoiceUrl/buildStatusUrl/isForeignWebhook — то же самое ставим пул-номеру при выдаче |
| Env | backend/src/config.ts | кредов callmax нет — добавить опциональный блок |
| UI Numbers | frontend/src/pages/dashboard/Numbers.tsx | форма добавления + валидаторы (frontend/src/lib/validators/twilio.ts); хелперы canAddNumber / fieldForBackendField / toastForAddResult / normalizePhoneRow / inlineError покрыты Numbers.test.tsx |
| Конструктор | frontend/src/pages/dashboard/Inbound.tsx | create/edit/delete/publish; default/reserve из api.getPhoneNumbers(); страницы Agents.tsx нет — создаём переименованием |
| Плейсхолдер | frontend/src/pages/dashboard/Outbound.tsx | пустой «coming soon» — удаляем без потерь |
| Тест-стиль | backend/test/*.test.ts | Fastify + vi.hoisted() mockPrisma + signSession cookie auth |

**Критическая находка №1:** для номеров из пула надо расширить оба резолвера (resolveCredsForNumber, lookupAuthTokenByAccountSid) — иначе входящий на пул-номер умрёт 403 (подпись) и запись разговора не стартует.
**Критическая находка №2:** DELETE /api/phone-numbers/:id уже авто-отцепляет номер от агентов — release пула делаем там же.

---

## Шаг 0 — миграция БД

Файл: backend/prisma/schema.prisma

1. Новая модель пула (наполняется владельцем вручную/SQL, UI не нужен в этой итерации):

```prisma
model SaasNumber {
  id             String    @id @default(cuid())
  phoneNumber    String    @unique // E.164, номер из Twilio-аккаунта callmax
  label          String?
  status         String    @default("free") // free | assigned
  assignedUserId String?
  note           String?
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt
  phoneNumbers   PhoneNumber[]
}
```

2. PhoneNumber: добавить `source String @default("own_twilio")` (own_twilio | callmax) и `saasNumberId String?` + relation → SaasNumber. Уникальность @@unique([userId, phoneNumber]) не менять (выдача создаёт обычную строку — webhook'и, Agent.defaultNumberId, Call работают без переделок).
3. Agent: добавить `clientNumber String?` — реальный номер клиента для сценария Main (информационный, для инструкций и UI). Поле direction уже есть.
4. Коды переадресации операторов (данные, не код):

```prisma
model CarrierForwardCode {
  id           String   @id @default(cuid())
  carrier      String   @unique // "Universal PSTN", "Verizon", "T-Mobile", ...
  codes        Json     // [{"code":"*72","kind":"all"},{"code":"*90","kind":"busy"}]
  instructions String?
}
```

5. Миграция + сид кодов (universal *72/*73, busy *90/*91, no-answer *92/*93, Verizon *71, T-Mobile *61/*67/*62, плюс текстовые инструкции для Dialpad/Ooma/Nextiva/AT&T/Google Voice): `cd backend && npx prisma migrate dev --name saas_pool_and_carrier_codes`.

Проверка: миграция зелёная; `npx prisma studio` — таблицы SaasNumber, CarrierForwardCode на месте.

## Шаг 1 — env-креды callmax + резолверы (backend)

Файлы: backend/src/config.ts, backend/src/twilio/resolveCreds.ts

1. config.ts: блок `callmaxTwilio: { accountSid: env.CALLMAX_TWILIO_ACCOUNT_SID ?? "", authToken: env.CALLMAX_TWILIO_AUTH_TOKEN ?? "" }` (обязательны только при работе с пулом — иначе понятная 400 при выдаче).
2. resolveCreds.ts:
   - resolveCredsForNumber: если pn.saasNumberId != null → вернуть { accountSid, authToken } из config.callmaxTwilio; не настроены → null + warn-лог «CALLMAX_TWILIO_* not configured». Ветку поставить **раньше** legacy-fallback по юзеру.
   - lookupAuthTokenByAccountSid: если accountSid === config.callmaxTwilio.accountSid и токен настроен → вернуть его. Это разблокирует подпись webhook для пул-номеров (иначе 403).
3. Тесты backend/test/twilio.resolveCreds.test.ts (стиль mockPrisma): callmax-номер → env-креды; свои номера → как сейчас (регресс); lookup по callmax AccountSid → токен; чужой SID → null; callmax без env → null (не кидает).

Проверка: `cd backend && npx vitest run test/twilio.resolveCreds.test.ts`.

## Шаг 2 — выдача/возврат номера из пула (backend)

Файлы: новый backend/src/routes/saasNumbers.routes.ts; правки backend/src/routes/twilio.routes.ts (delete), backend/src/server.ts (регистрация роутов).

1. GET /api/saas-numbers (authGuard) — пул: { id, phoneNumber, label, status } (Main-дропдаун берёт только status==="free").
2. POST /api/saas-numbers/:id/assign (authGuard):
   - race-safe бронь: `updateMany({ where: { id, status: "free" }, data: { status: "assigned", assignedUserId } })` → count===0 → 409 { code: "taken" };
   - если у юзера уже есть PhoneNumber с этим номером (повторный выбор другим агентом) → вернуть его id, ничего не создавать;
   - иначе: findIncomingPhoneNumber(config, callmaxSid, callmaxToken, e164) (номер обязан быть в нашем Twilio-аккаунте; берём remote.sid) → updateIncomingPhoneNumber ставит наш buildVoiceUrl/buildStatusUrl (как обычный add); ошибка Twilio → откатить бронь SaasNumber обратно в free, 502;
   - создать PhoneNumber: { userId, source: "callmax", saasNumberId, phoneNumber, twilioSid: remote.sid, friendlyName: remote.friendlyName, status: "active" } (twilioAccountId = null — креды резолвятся Шагом 1);
   - вернуть { phoneNumberId }.
3. Release: в DELETE /api/phone-numbers/:id (twilio.routes.ts) после авто-отцепления агентов: если pn.saasNumberId → `prisma.saasNumber.update({ status: "free", assignedUserId: null })`. Номер остаётся с нашим webhook'ом; вход на освобождённый номер → «Agent not configured» — безопасно.
4. GET /api/carrier-codes (authGuard) → { carrier, codes, instructions }[] для мастера.
5. В GET /api/phone-numbers добавить source и saasNumberId в ответ (бэйджи в UI).

Проверка: новый backend/test/saasNumbers.routes.test.ts: assign свободного → ok; повторный → reuse уже существующего PhoneNumber; assign занятого другим юзером → 409; Twilio-ошибка → бронь откачена в free.

## Шаг 3 — структура (frontend)

Файлы: frontend/src/App.tsx, frontend/src/components/layout/DashboardLayout.tsx, frontend/src/pages/dashboard/*.

1. `git mv Inbound.tsx Agents.tsx` (переименовать файл; экспорт по умолчанию переименовать в Agents).
2. App.tsx: route /dashboard/agents = <Agents/>; добавить редирект /dashboard/inbound → /dashboard/agents (по образцу существующего redirects); /dashboard/campaigns редиректить тоже на /dashboard/agents.
3. DashboardLayout.tsx NAV: { to: "/dashboard/agents", label: "Agents", icon: PhoneIncoming }; пункт **Outbound удалить**; пункт **Numbers остаётся**.
4. Удалить frontend/src/pages/dashboard/Outbound.tsx (пустой placeholder). Campaigns.tsx не маршрутизирован — не трогаем чужое.
5. frontend/src/lib/api.ts: в type Agent добавить direction: string; clientNumber: string | null; методы getSaasNumbers(), assignSaasNumber(id), getCarrierCodes().
6. Overview.tsx / Analytics.tsx не трогать: табы inbound/outbound в Analytics — это Call.direction, не страницы.

Проверка: `cd frontend && npx vitest run` зелёный; вручную /dashboard/agents открывается, /dashboard/inbound редиректит.

## Шаг 4 — конструктор агента (Agents.tsx)

Файлы: frontend/src/pages/dashboard/Agents.tsx (бывш. Inbound.tsx), новый компонент frontend/src/components/NumberConnect.tsx.

1. **Тип звонков**: radio inbound | outbound в форме; в save() payload добавить direction. Backend: см. Шаг 6.
2. **Outbound — визуал only**: при direction==="outbound" раздел «Исходящий номер»: radio «Свой Twilio» (список своих phoneNumbers) / «Callmax» (свободные из getSaasNumbers()); выбор кладётся в уже существующий defaultNumberId без доп. поведения; подпись «Outbound calls — coming soon» (outbound: postponed — visual only). Больше ничего: реальный обзвон — отдельная задача.
3. **Inbound — сценарии номера** (блок «Phone number» вместо голого дропдауна):
   - таб **«Your Twilio»**: переносим форму добавления из Numbers.tsx в `<NumberConnect onAdded={(id) => setDefaultNumberId(id)} />`; хелперы (canAddNumber/fieldForBackendField/toastForAddResult/inlineError/normalizePhoneRow) и логика addNumber переезжают в NumberConnect.tsx (обновить импорты в Numbers.test.tsx); после успешного add номер сразу выбирается как default.
   - таб **«Main»**:
     - поле «Ваш реальный номер» (валидация validateE164) → clientNumber в payload;
     - дропдаун «Forward number» = свободные номера пула; выбор → assignSaasNumber(id) → defaultNumberId; 409 «taken» → подсказка выбрать другой;
     - блок-инструкция: селект оператора из getCarrierCodes() → коды + instructions, выбранный callmax-номер подставлен в текст; предупреждения текстом: канадские операторы — отключить голосовую почту оператора; iPhone Live Voicemail выключить; оператор может подменять номер звонящего;
     - после publish: панель «Проверка переадресации» — позвоните на свой Main **с другого телефона**; агент ответил → переадресация работает; звонок уже виден в Analytics/webhook'ом (Call создаётся по To — бэкенд-изменений не нужно).
4. Таблица агентов: добавить колонку-бейдж direction (2 строки, дёшево).

## Шаг 5 — Numbers → только список

Файл: frontend/src/pages/dashboard/Numbers.tsx

1. Убрать блок формы добавления (grid Phone/SID/Token) — логика уже вынесена в NumberConnect.tsx (Шаг 4).
2. Таблица как есть (reconfigure/override/delete/CNAM toggle) + колонка «Source» (бэйдж callmax/own). Delete callmax-номера = release (Шаг 2.3).
3. Numbers.test.tsx: тесты формы переносятся в новый frontend/src/components/NumberConnect.test.tsx (describe-блоки переехать, импорт из нового места); тесты таблицы/масок остаются.

Проверка: `cd frontend && npx vitest run` зелёный; вручную: список, delete callmax-номера → пул снова free (GET /api/saas-numbers).

## Шаг 6 — backend-валидация direction + мелочи

Файл: backend/src/routes/agents.routes.ts

1. POST /api/agents: `const direction = String(b.direction ?? "inbound"); if (!["inbound","outbound"].includes(direction)) → 400;` положить в create-data.
2. PUT: то же в optional-разделе.
3. clientNumber: пусто → null; не пусто → через normalizeE164 (backend/src/validators/twilio.ts).
4. Тест backend/test/agents.routes.test.ts: без direction → inbound (регресс); outbound → сохраняется; невалидный → 400.

## Шаг 7 — сквозная поверка (ручной сценарий)

1. `npx prisma migrate dev` (Шаг 0) + сид кодов.
2. Railway env: CALLMAX_TWILIO_ACCOUNT_SID, CALLMAX_TWILIO_AUTH_TOKEN.
3. Владелец: вставить пул-номер(а) в SaasNumber (SQL/psql).
4. Клиент: создать агента inbound → сценарий Main: свой номер + выбор пул-номера → сохранить, опубликовать. Проверить в Twilio, что у выданного номера webhook = наш /twilio/voice (это делает assign).
5. С телефона №2 позвонить на реальный номер клиента: агент должен ответить; в /dashboard/analytics появился Call (direction=inbound, from=телефон №2, to=пул-номер).
6. Второй юзер: попытка взять тот же пул-номер → 409 «taken».
7. Удалить номер в Numbers → пул снова free.
8. Outbound-агент: «coming soon» в UI, публикация/список работают как сейчас.

---

## Отложено (маркеры, не в этой итерации)

- **Outbound реальный**: набор/обзвон, targets/CSV, caller-id, цены — отдельная задача (UI-элементы под него появятся в Шаге 4).
- Отдельный интерактивный «мастер проверки» — заменён инструкцией + Analytics (согласовано: проверку делает сам пользователь).
- UI-админка пула SaasNumber — владелец правит руками (SQL), пока не нужно.
- Campaigns.tsx — не маршрутизирован, чистка не в этой итерации.

## Риски и допущения

- **Подпись webhook для пул-номеров** работает только при настроенном CALLMAX_TWILIO_*; без Шага 1 входящий на пул-номер = 403. Env задеплоить в Шаге 7.
- Запись/транскрипт на пул-номерах тарифицируется на Twilio-аккаунте callmax (осознанно — это часть бизнес-модели «Main»).
- Legacy-fallback в resolveCredsForNumber (первый TwilioAccount юзера) не должен применяться к callmax-номерам — ветка source стоит раньше.
- twilioSid глобально unique: пул-номер может существовать только в одной PhoneNumber-строке — правило 1:1 через статус брони это обеспечивает.
- Коды переадресации зависят от оператора и со временем меняются — хранятся в CarrierForwardCode (данных), не в коде; правка хозяина без деплоя.
