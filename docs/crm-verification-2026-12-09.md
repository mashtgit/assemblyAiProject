# CRM Modernization v2 — Verification Record (Task 0, 09.12.2026)

Plan: `C:\Users\gel\.opencode\plan\2026-12-09_crm-modernization-final-plan-v2.md`
Branch: `crm-modernization-v2`. Все проверки ниже — read-only, секретов не записано.

## G1 — prod DB identity, row counts, migration parity: **PASS**

Прод-БД определена через Railway CLI (`railway variable list --service Postgres` → `PGDATABASE`) и backend-переменную `DATABASE_URL=${{ Postgres.DATABASE_URL }}`.

- **Prod database name: `railway`** (инстанс Postgres в проекте `callmax`, env `callmax env`).
- **Dev database name: `callmax_dev`** (`backend/.env` → TCP proxy `altaria.proxy.rlwy.net:52182`).
- `_prisma_migrations`: **18 в prod, 18 в dev, имена идентичны** (полный список совпадает, последняя `20261206063741_crm_v1`). `npx prisma migrate status` в dev: *Database schema is up to date*.
- `npx prisma db pull --print`: **17 моделей** в dev (совпадает со `schema.prisma`).

Row counts (09.12.2026, read-only `count(*)`):

| Таблица | prod (`railway`) | dev (`callmax_dev`) |
|---|---|---|
| Business | **2** | 0 |
| BusinessMember | **2** | 0 |
| Contact | **1** | 0 |
| Employee | **2** | 0 |
| Service | **3** | 0 |
| Vehicle | 0 | 0 |
| Appointment | **1** | 0 |

**Вывод:** прод **не пуст** (в отличие от dev). Правило плана активно: любой data-affecting шаг (бэкфиллы Task 4/8) обязан валидироваться против этих строк; при расхождении — стоп и перепланирование.

## G2 — prod backup + restore proof: **PENDING (человек)**

- Бэкапы volumes в Railway — Pro-функция; `create-service-backup` / `restore-service-backup` (swap volume) и `restore-database-to-time` (PITR → новый сервис) затрагивают инфраструктуру и стоимость — это действия человека.
- **Что нужно сделать владельцу до Task 3:**
  1. Создать бэкап сервиса `Postgres` (dashboard → Backups, или `create-service-backup`).
  2. Восстановить его в изолированной БД/сервисе и подтвердить, что `_prisma_migrations` = 18 и CRM-строки совпадают с таблицей выше.
  3. Записать сюда дату/подтверждение.
- **Статус: блокирует Task 3** (по плану).

## G3 — dev/prod contradiction: **RESOLVED**

Было: `README.md:142` и `AGENTS.md:4` (uncommitted-правки от 06.12.2026) утверждали «dev = prod, `migrate dev` применяет миграцию к prod-БД»; `.env.example:14-15` и живой URL — `callmax_dev`.

Проверено 09.12.2026: это **разные базы одного инстанса**. `migrate dev` применяет изменения **только к `callmax_dev`**; до prod доходит только `migrate deploy` на деплое. Противоречие устранено правкой `README.md` и `AGENTS.md` в этом же коммите; правило аддитивности и порядок отката сохранены.

## Baseline (Task 0 Step 3): **GREEN**

| Пакет | Тесты | Сборка |
|---|---|---|
| backend | **55 файлов / 640 тестов — passed** | `npm run build` exit 0 |
| frontend | **8 файлов / 40 тестов — passed** | `npm run build` OK (367 kB) |

(План ожидал ~596 backend-тестов — фактически 640; расхождение в большую сторону, записано.)

## Gate status

| Gate | Статус |
|---|---|
| G1 | ✅ PASS (см. выше) |
| G2 | ⏳ PENDING — человек, блокирует Task 3 |
| G3 | ✅ RESOLVED (доки исправлены) |
| G4–G8 | открыты, свои Tasks (1, 4, 11, 1, все) |
