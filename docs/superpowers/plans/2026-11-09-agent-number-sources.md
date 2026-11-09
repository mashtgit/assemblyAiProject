# План: source для номеров клиента в конструкторе агента

Дата: 2026-11-09 • Репозиторий: `C:\Users\gel\Documents\assemblyai` (callmax SaaS)
Статус: **согласовано 2026-11-09** — «Main» пишет отдельную строку `PhoneNumber`; «Your Twilio» сохраняет номер без предварительного добавления.

## Цель (из запроса)

1. В сценарии **«Your Twilio»** заменить выпадающий список «Default number» на поле ввода **«Your Twilio Number»**.
2. Пользователь **не должен** добавлять номер заранее (SID/token не обязательны для сохранения). При сохранении агента номер создаётся/находится в `PhoneNumbers`, `source = "ClientTwilioNumber"`.
3. Сохранённые номера отображаются на `/dashboard/numbers`.
4. В сценарии **«Main (forward via Callmax)»** при сохранении писать `source = "ClientRealNumber"` для реального номера клиента.
5. Дать возможность ввести новый номер, а не выбирать только из уже существующих.

## Что уже есть (факты из кода)

| Место | Что делает |
|---|---|
| `frontend/src/pages/dashboard/Agents.tsx:371-390` | Сценарий `your_twilio`: `<select>` «Default number» из `phones`, ниже — `NumberConnect`. |
| `frontend/src/pages/dashboard/Agents.tsx:127-169` | `save()`: отправляет `defaultNumberId`; `clientNumber` — только для `main`. |
| `frontend/src/components/NumberConnect.tsx:86-123` | Добавляет номер через `POST /api/phone-numbers`: SID + Auth Token, live-check, установка webhook. |
| `backend/src/routes/agents.routes.ts:80-187` | POST агента: валидация `defaultNumberId`, создание `Agent`. |
| `backend/src/routes/agents.routes.ts:189-346` | PUT агента: обновление `defaultNumberId` / `clientNumber`. |
| `backend/src/routes/twilio.routes.ts:57-143` | POST номера: при существующей строке сразу 409 duplicate. |
| `backend/prisma/schema.prisma:44-65` | `PhoneNumber.source` default `own_twilio`; `@@unique([userId, phoneNumber])`. |
| `frontend/src/pages/dashboard/Numbers.tsx:126-155` | Бейдж source, webhook-кнопки. |

## Ключевое решение (подтверждено 2026-11-09)

Реальный номер клиента в сценарии «Main» **не является Twilio-номером**. Для `source = "ClientRealNumber"` создаётся **информационная строка** `PhoneNumber`:

- `phoneNumber` = реальный номер;
- `source = "ClientRealNumber"`;
- `twilioSid = null`, `twilioAccountId = null`, `saasNumberId = null`;
- `status = "active"`.

Forward-номер из пула Callmax остаётся отдельной строкой с `source = "callmax"` и остаётся `Agent.defaultNumberId`. Его source **не перезаписываем**.

Для «Your Twilio» строка создаётся **при сохранении агента**:

- `phoneNumber` = введённый номер;
- `source = "ClientTwilioNumber"`;
- `twilioSid = null`, `twilioAccountId = null`, `saasNumberId = null`;
- `status = "pending"` (номер сохранён, но ещё не подключён к Twilio).

Позже пользователь может открыть агента, ввести SID/token и нажать «Add number» — существующая строка **обновляется** (получает `twilioSid`, аккаунт, webhook), а не падает с 409.

## Допущения

- **A1.** Сохранение агента создаёт «черновую» строку номера. SID/token не обязательны. Звонки на такой номер не пойдут, пока он не подключён — это ожидаемо.
- **A2.** `source` выставляется при сохранении агента (для нового номера — сразу при создании строки).
- **A3.** Значения source — ровно `ClientTwilioNumber` и `ClientRealNumber`. Старые `own_twilio` остаются legacy и в UI показываются как «Your Twilio».
- **A4.** Переиспользовать один номер в нескольких агентах можно. Ограничение «один номер = один агент» не вводим.
- **A5.** `Reserve number` пока оставляем как есть (select). Запрос касается только «Default number» → «Your Twilio Number».

## Затрагиваемые файлы

**Backend**
- `backend/src/agents/numberSources.ts` — новый helper: `resolveClientTwilioNumber` + `syncAgentNumberSources`.
- `backend/src/routes/agents.routes.ts` — приём `defaultNumber` в POST/PUT, вызов helper.
- `backend/src/routes/twilio.routes.ts` — POST номера обновляет «черновую» строку вместо 409; DELETE чистит `Agent.clientNumber` для `ClientRealNumber`.
- `backend/prisma/schema.prisma` — только комментарий к `PhoneNumber.source` (миграция не нужна).
- `backend/test/agents.routes.test.ts`, `backend/test/twilio.routes.test.ts` (или `phoneNumbers*.test.ts`) — тесты.

**Frontend**
- `frontend/src/pages/dashboard/Agents.tsx` — input, label, состояние, payload `defaultNumber`, пропсы `NumberConnect`.
- `frontend/src/components/NumberConnect.tsx` — controlled phone, скрытие внутреннего поля, переиспользование только подключённого номера.
- `frontend/src/pages/dashboard/Numbers.tsx` — бейджи новых source, «Not connected» для чернового `ClientTwilioNumber`, скрытие Twilio-действий для `ClientRealNumber`.
- `frontend/src/components/NumberConnect.test.tsx` — тест поиска подключённого номера.
- `frontend/src/lib/api.ts` — типы не меняются (`source?: string` уже есть).

**Не трогаем**
- `resolveCredsForNumber` — ветвление идёт по `saasNumberId`, а не по `source`.
- `saasNumbers.routes.ts` — pool-номер остаётся `source: "callmax"`.
- `POST /api/phone-numbers` при подключённом номере — по-прежнему 409 duplicate.

---

## Задачи

### Task 0. Backend: тесты до реализации

**Файл:** `backend/test/agents.routes.test.ts`

1. Добавить в `mockPrisma`:
   ```ts
   const phoneNumber = { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() };
   // mockPrisma = { agent, gatewayLlmModel, phoneNumber }
   ```
2. Тест «POST Your Twilio без SID/token создаёт черновую строку»:
   - `phoneNumber.findFirst` → `null`.
   - POST с `defaultNumber: "+14143386255"`, без `defaultNumberId`.
   - Ожидать `phoneNumber.create` с `data: expect.objectContaining({ phoneNumber: "+14143386255", source: "ClientTwilioNumber", status: "pending" })`.
   - Ожидать `agent.create` с `defaultNumberId` = id созданной строки.
3. Тест «POST Your Twilio с существующим номером переиспользует строку»:
   - `phoneNumber.findFirst` → `{ id: "pn1", userId: "u1", phoneNumber: "+14143386255", source: "ClientTwilioNumber", twilioSid: null, saasNumberId: null }`.
   - Ожидать `agent.create` с `defaultNumberId: "pn1"`; `phoneNumber.create` не вызывается.
4. Тест «POST Main создаёт ClientRealNumber»:
   - `phoneNumber.findFirst` → `null`.
   - POST с `clientNumber: "+14143386255"`.
   - Ожидать `phoneNumber.create` с `source: "ClientRealNumber"`.
5. Тест «POST Main не перезаписывает callmax»:
   - `defaultNumberId: "pn_pool"`, `clientNumber: "+14143386255"`.
   - Ожидать, что `phoneNumber.updateMany` для pool-номера **не** вызывается.
6. Тест «PUT меняет source при смене clientNumber / defaultNumber» — аналогично.

**Проверка:** тесты падают (helper ещё нет).

---

### Task 1. Backend: helper `numberSources.ts`

**Новый файл:** `backend/src/agents/numberSources.ts`

```ts
import { prisma } from "../db/client.js";
import { normalizeE164 } from "../validators/twilio.js";

export const CLIENT_TWILIO_SOURCE = "ClientTwilioNumber";
export const CLIENT_REAL_SOURCE = "ClientRealNumber";

/**
 * Возвращает id PhoneNumber для введённого клиентского Twilio-номера.
 * Создаёт черновую строку (без SID/token), если номера ещё нет.
 * Не трогает pool-номера и реальные номера клиента.
 */
export async function resolveClientTwilioNumber(userId: string, raw: string): Promise<string> {
  const e164 = normalizeE164(raw); // throws ValidationError
  const existing = await prisma.phoneNumber.findFirst({ where: { userId, phoneNumber: e164 } });

  if (existing) {
    if (existing.source === "callmax" || existing.source === "ClientRealNumber") {
      throw new Error("this number is already used as a Callmax or real number");
    }
    if (existing.source !== CLIENT_TWILIO_SOURCE) {
      await prisma.phoneNumber.update({
        where: { id: existing.id },
        data: { source: CLIENT_TWILIO_SOURCE },
      });
    }
    return existing.id;
  }

  const created = await prisma.phoneNumber.create({
    data: { userId, phoneNumber: e164, source: CLIENT_TWILIO_SOURCE, status: "pending" },
  });
  return created.id;
}

/**
 * Main: реальный номер клиента — информационная строка.
 * Your Twilio: связанный default-номер получает ClientTwilioNumber.
 */
export async function syncAgentNumberSources(
  userId: string,
  defaultNumberId: string | null,
  clientNumber: string | null,
): Promise<void> {
  if (clientNumber) {
    const existing = await prisma.phoneNumber.findFirst({
      where: { userId, phoneNumber: clientNumber },
    });
    if (!existing) {
      await prisma.phoneNumber.create({
        data: { userId, phoneNumber: clientNumber, source: CLIENT_REAL_SOURCE, status: "active" },
      });
    } else if (!existing.twilioSid && !existing.saasNumberId) {
      await prisma.phoneNumber.update({
        where: { id: existing.id },
        data: { source: CLIENT_REAL_SOURCE },
      });
    }
    return;
  }

  if (defaultNumberId) {
    await prisma.phoneNumber.updateMany({
      where: {
        id: defaultNumberId,
        userId,
        source: { in: ["own_twilio", CLIENT_TWILIO_SOURCE] },
      },
      data: { source: CLIENT_TWILIO_SOURCE },
    });
  }
}
```

**Вызовы в `backend/src/routes/agents.routes.ts`:**

- POST: после парсинга `clientNumber` (после строки 100) и до валидации `defaultNumberId`:
  ```ts
  let resolvedDefaultNumberId = defaultNumberId;
  if (b.defaultNumber !== undefined) {
    const raw = b.defaultNumber === null ? "" : String(b.defaultNumber).trim();
    if (raw) {
      try { resolvedDefaultNumberId = await resolveClientTwilioNumber(req.userId!, raw); }
      catch (e) { return reply.code(400).send({ error: (e as Error).message, code: "invalid_default_number" }); }
    } else {
      resolvedDefaultNumberId = null;
    }
  }
  ```
  Далее везде вместо `defaultNumberId` использовать `resolvedDefaultNumberId` (валидация, media-provisioning, `agent.create`).
  После валидации, перед media-provisioning:
  ```ts
  await syncAgentNumberSources(req.userId!, resolvedDefaultNumberId, clientNumber);
  ```
- PUT: после блока `clientNumber` (после строки 300):
  ```ts
  if (b.defaultNumber !== undefined) {
    const raw = b.defaultNumber === null ? "" : String(b.defaultNumber).trim();
    if (raw) {
      try { updates.defaultNumberId = await resolveClientTwilioNumber(req.userId!, raw); }
      catch (e) { return reply.code(400).send({ error: (e as Error).message, code: "invalid_default_number" }); }
    } else {
      updates.defaultNumberId = null;
    }
  }
  const nextClientNumber = b.clientNumber !== undefined
    ? (updates.clientNumber as string | null)
    : existing.clientNumber;
  const nextDefaultNumberId = b.defaultNumber !== undefined
    ? (updates.defaultNumberId as string | null)
    : (b.defaultNumberId !== undefined ? (updates.defaultNumberId as string | null) : existing.defaultNumberId);
  await syncAgentNumberSources(req.userId!, nextDefaultNumberId, nextClientNumber);
  ```
- В условии media-блока (строка 301) добавить `|| b.defaultNumber !== undefined`:
  ```ts
  if (b.callRecord !== undefined || b.callTranscript !== undefined || b.defaultNumberId !== undefined || b.defaultNumber !== undefined) {
  ```
- Внутри media-блока `numId` брать с учётом `updates.defaultNumberId`:
  ```ts
  const numId = b.defaultNumber !== undefined || b.defaultNumberId !== undefined
    ? (updates.defaultNumberId as string | null)
    : (existing.defaultNumberId as string | null);
  ```

**Схема:** обновить комментарий:
```prisma
source String @default("own_twilio") // own_twilio | callmax | ClientTwilioNumber | ClientRealNumber
```
Миграция не нужна (только комментарий).

**Проверка:** `cd backend && npx tsc --noEmit && npm test -- agents.routes.test.ts`

---

### Task 2. Backend: `POST /api/phone-numbers` подключает черновую строку

**Файл:** `backend/src/routes/twilio.routes.ts:79-143`

Заменить pre-check:
```ts
const existing = await prisma.phoneNumber.findFirst({ where: { userId: req.userId!, phoneNumber: e164 } });
if (existing && existing.twilioSid) {
  return reply.code(409).send({ code: "duplicate", error: "Number already in your list" });
}
if (existing && (existing.source === "callmax" || existing.source === "ClientRealNumber")) {
  return reply.code(409).send({ code: "duplicate", error: "Number already in your list" });
}
```
После успешного `updateIncomingPhoneNumber` вместо `create`:
```ts
const data = {
  twilioAccountId: acc.id,
  twilioSid: remote.sid,
  friendlyName: remote.friendlyName,
  status: "active",
  callerNameLookup,
};
if (existing) {
  const updated = await prisma.phoneNumber.update({ where: { id: existing.id }, data });
  return { result: { id: updated.id, phoneNumber: e164, twilioSid: remote.sid, accountSidMasked: maskAccountSid(sid), status: "ok" } };
}
// иначе — прежний create
```

В ветке `isForeignWebhook` (строки 114–124) — то же самое, но:
- `callerNameLookup: false`;
- **не** вызывать `updateIncomingPhoneNumber` (чужой webhook не трогаем);
- вернуть `status: "foreign_webhook"` в ответе. `PhoneNumber.status` при этом остаётся `"active"` (не `"foreign_webhook"` — такого значения в схеме нет).

**Гонка:** если `existing` был `null` на pre-check, а параллельный запрос уже создал черновую строку, `create` упадёт с `P2002`. Обработать:
```ts
catch (e) {
  if ((e as { code?: string }).code === "P2002") {
    const raced = await prisma.phoneNumber.findFirst({ where: { userId: req.userId!, phoneNumber: e164 } });
    if (raced && !raced.twilioSid && raced.source === "ClientTwilioNumber") {
      const updated = await prisma.phoneNumber.update({ where: { id: raced.id }, data });
      return { result: { id: updated.id, phoneNumber: e164, twilioSid: remote.sid, accountSidMasked: maskAccountSid(sid), status: "ok" } };
    }
    return reply.code(409).send({ code: "duplicate", error: "Number already in your list" });
  }
  throw e;
}
```

**Тесты:**
- POST с существующей черновой `ClientTwilioNumber` (twilioSid null) → `phoneNumber.update`, не 409.
- POST с уже подключённой строкой → 409 duplicate.
- POST с `callmax`/`ClientRealNumber` → 409 duplicate.

**Проверка:** `cd backend && npm test -- twilio.routes.test.ts` (или соответствующий файл).

---

### Task 3. Backend: удаление `ClientRealNumber` чистит `Agent.clientNumber`

**Файл:** `backend/src/routes/twilio.routes.ts:226-239`

Перед `phoneNumber.delete`:
```ts
if (pn.source === "ClientRealNumber") {
  await prisma.agent.updateMany({
    where: { userId: req.userId!, clientNumber: pn.phoneNumber },
    data: { clientNumber: null },
  });
}
```

**Тест:** удаление строки с `source: "ClientRealNumber"` вызывает `agent.updateMany` с `data: { clientNumber: null }`.

---

### Task 4. Frontend: `NumberConnect` — controlled phone + подключение черновой строки

**Файл:** `frontend/src/components/NumberConnect.tsx`

1. Расширить пропсы:
   ```ts
   type Props = {
     onAdded?: (id: string) => void;
     phone?: string;
     onPhoneChange?: (v: string) => void;
     showPhone?: boolean;
     existingNumbers?: { id: string; phoneNumber: string; twilioSid: string | null }[];
   };
   ```
2. Внутри:
   ```ts
   const [internalPhone, setInternalPhone] = useState("");
   const value = phone ?? internalPhone;
   const setValue = onPhoneChange ?? setInternalPhone;
   ```
3. Все проверки/`canAddNumber` — на `value`.
4. В `addNumber()` после `validateE164(value)`:
   ```ts
   const existing = existingNumbers?.find((n) => n.phoneNumber === e164);
   if (existing?.twilioSid) {
     toast.success(`Using existing number ${e164}`);
     onAdded?.(existing.id);
     if (!onPhoneChange) setInternalPhone("");
     return;
   }
   // если строка черновая (twilioSid null) — идём в API: backend обновит её
   ```
5. Поле телефона рендерить только при `showPhone !== false`.
6. После успешного добавления: `if (!onPhoneChange) setInternalPhone("")`.

**Тест:** `frontend/src/components/NumberConnect.test.tsx` — чистая функция:
```ts
export function findConnectedNumber(
  rows: { id: string; phoneNumber: string; twilioSid: string | null }[],
  e164: string,
): { id: string; phoneNumber: string; twilioSid: string | null } | undefined {
  return rows.find((r) => r.phoneNumber === e164 && !!r.twilioSid);
}
```
Проверить: находит подключённый, возвращает `undefined` для чернового и нового.

---

### Task 5. Frontend: `Agents.tsx` — поле «Your Twilio Number» без предварительного добавления

**Файл:** `frontend/src/pages/dashboard/Agents.tsx`

1. Состояние:
   ```ts
   const [twilioNumber, setTwilioNumber] = useState("");
   ```
2. `editAgent`: `setTwilioNumber(a.clientNumber ? "" : (a.defaultNumber?.phoneNumber ?? ""));`
3. `resetForm`: `setTwilioNumber("");`
4. Заменить блок `Default number` (строки 374-380) на:
   ```tsx
   <div className="min-w-[180px] flex-1">
     <label className="block text-sm font-medium mb-1">Your Twilio Number</label>
     <input
       placeholder="+15551111111"
       value={twilioNumber}
       onChange={(e) => { setTwilioNumber(e.target.value); setDefaultNumberId(""); }}
       className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-mono"
     />
   </div>
   ```
   `Reserve number` оставить как есть.
5. `NumberConnect` (строка 389):
   ```tsx
   <NumberConnect
     onAdded={(id) => setDefaultNumberId(id)}
     phone={twilioNumber}
     onPhoneChange={setTwilioNumber}
     showPhone={false}
     existingNumbers={phones}
   />
   ```
6. Расширить тип `phones`:
   ```ts
   const [phones, setPhones] = useState<{ id: string; phoneNumber: string; twilioSid: string | null; source?: string }[]>([]);
   ```
7. В `save()` **убрать** guard «Add this number first». Payload:
   ```ts
   const isYourTwilio = direction === "inbound" && scenario === "your_twilio";
   const payload = {
     ...,
     defaultNumber: isYourTwilio ? (twilioNumber.trim() || null) : null,
     defaultNumberId: isYourTwilio ? null : (defaultNumberId || null),
   };
   ```
   Для `main` `defaultNumberId` — pool-номер; для `outbound` — прежнее поведение.

**Проверка:** `cd frontend && npx tsc --noEmit -p tsconfig.app.json && npm test`

---

### Task 6. Frontend: `Numbers.tsx` — отображение новых source и чернового номера

**Файл:** `frontend/src/pages/dashboard/Numbers.tsx`

1. Бейдж:
   ```tsx
   {n.source === "callmax" ? (
     <span ...>Callmax pool</span>
   ) : n.source === "ClientRealNumber" ? (
     <span ...>Client real number</span>
   ) : (
     <span ...>Your Twilio</span>
   )}
   ```
2. Для `ClientRealNumber` скрыть CNAM-чекбокс и webhook-кнопки:
   - CNAM: `n.source === "ClientRealNumber" ? <span className="text-xs text-slate-400">—</span> : <label>...</label>`
   - Webhook: `n.source === "ClientRealNumber" ? <span className="text-xs text-slate-400">—</span> : n.twilioSid ? ... : ...`
3. Для `ClientTwilioNumber` с `twilioSid === null`:
   - Показать бейдж **«Not connected»**.
   - **Не показывать** «Configure now» (он сейчас требует `twilioSid` и вернёт 400).
   - Подсказка: «Open the agent and add Account SID + Auth Token to connect.»
   ```tsx
   {n.source === "ClientTwilioNumber" && !n.twilioSid ? (
     <span className="text-xs text-slate-500">Not connected — open the agent to add SID/token</span>
   ) : n.twilioSid ? (
     <span ...>Configured</span>
   ) : (
     <>Not configured + Configure now</>
   )}
   ```
4. Для `ClientTwilioNumber` с `twilioSid` добавить кнопку **«Check webhook»** (ghost), вызывающую существующий `reconfigure(n.id)`:
   ```tsx
   {n.source === "ClientTwilioNumber" && n.twilioSid && (
     <Button size="sm" variant="ghost" onClick={() => reconfigure(n.id)} loading={reconfiguringId === n.id} disabled={reconfiguringId === n.id}>
       Check webhook
     </Button>
   )}
   ```
   Почему это нужно: `POST /api/phone-numbers` при чужом webhook создаёт/обновляет строку с `twilioSid`, но **не** ставит наш webhook. Без этой кнопки Numbers показывал бы «Configured» и не давал дойти до Override. `reconfigure` вернёт 409 с текущим чужим URL — существующий баннер `confirmOverrideId` покажет Override.
5. `Account` уже покажет `—` (account = null).

**Проверка:** визуально + `npm run build`.

---

### Task 7. Финальная проверка

```bash
# backend
cd backend
npx tsc --noEmit
npm test

# frontend
cd ../frontend
npx tsc --noEmit -p tsconfig.app.json
npm test
npm run build
```

**Ручной E2E:**
1. Create agent → Your Twilio → ввести новый номер → Save (draft), **без SID/token**.
2. В БД: `PhoneNumber.source = 'ClientTwilioNumber'`, `status = 'pending'`, `twilioSid = null`; `Agent.defaultNumberId` указывает на неё.
3. `/dashboard/numbers`: номер виден, бейдж «Your Twilio», «Not connected».
4. Edit agent → ввести SID/token → Add number → строка обновляется (`twilioSid`, аккаунт, webhook), не 409.
5. Create agent → Main → ввести реальный номер → выбрать pool-номер → Save.
6. В БД: `PhoneNumber.source = 'ClientRealNumber'` у реального номера; pool-строка осталась `source = 'callmax'`; `Agent.defaultNumberId` = pool-номер.
7. Numbers page: реальный номер — «Client real number», без Configure/CNAM.

---

## Открытые вопросы / риски

1. **Трактовка «Main» — решено:** отдельная информационная строка `PhoneNumber` для реального номера, pool-строка остаётся `callmax`.
2. **Черновой номер не работает до подключения.** Пока нет `twilioSid`/webhook, звонки на номер не идут. Подключение — через Edit agent → SID/token → Add number. Если нужна отдельная форма подключения прямо на `/dashboard/numbers` — это следующий шаг.
3. **Чужой webhook при подключении.** `POST /api/phone-numbers` в этом случае **не** ставит наш webhook: строка получает `twilioSid` и `status: "active"`, а ответ — `status: "foreign_webhook"` (фронт показывает warning-toast). Звонки не пойдут, пока пользователь не сделает Override. В Numbers для этого добавлена кнопка «Check webhook» → `reconfigure` → 409 с чужим URL → существующий баннер Override. Без кнопки строка выглядела бы как «Configured» и Override был бы недоступен.
4. **Старые `own_twilio`.** Не мигрируем. В UI остаются «Your Twilio». При сохранении агента с таким номером source обновится на `ClientTwilioNumber`.
5. **Смена сценария.** При переключении Main → Your Twilio `defaultNumberId` не очищается. Можно случайно сохранить pool-номер в Your Twilio. Backend не перезапишет `callmax`, но агент будет использовать pool-номер. При необходимости — очищать `defaultNumberId` при смене сценария.
6. **Смена реального номера.** Старая строка `ClientRealNumber` остаётся в `PhoneNumbers`. При необходимости — удалять её, если на неё не ссылается ни один агент.
7. **Переиспользование номера.** Ограничение «один номер = один агент» не вводим. Если нужно — отдельное правило уникальности.
