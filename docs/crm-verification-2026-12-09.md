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

## G2 — prod backup + restore proof: **PASS (09.12.2026)**

Railway-managed backups are **not available on this workspace**: `create-service-backup` and
`update-service-backup-schedule` return *"Manual backups and backup schedules are only available
for Pro workspaces"*, and `pitr.enabled = false`. Before this task the prod DB had **zero
backups and no schedule** — the restore path had to be built manually.

Done:

1. **Logical backup taken** (read-only on prod, no downtime):
   ```bash
   railway ssh --service Postgres -- pg_dump -U postgres -d railway -Fp > callmax-railway-2026-12-09.sql
   ```
   Artifact: `C:\Users\gel\Documents\callmax-db-backups\callmax-railway-2026-12-09.sql` (54 KB,
   outside the repository — prod data is never committed).
2. **Restore proved** into an isolated database on the same instance
   (`callmax_restore_check`), then verified with read-only counts:
   `Business 2, BusinessMember 2, Contact 1, Employee 2, Service 3, Vehicle 0, Appointment 1`,
   `_prisma_migrations` = 18 (identical names), 18 tables in `public` — **sameCounts: true,
   sameMigrations: true → RESTORE PROOF: PASS**. The temporary database was dropped afterwards.
3. **Isolated test database created**: `callmax_crm_test` (empty, never restored) — this is the
   `TEST_DATABASE_URL` target for integration tests and migration rehearsals (G4).

**Backup policy from now on:** take a logical dump before every production migration and keep it
outside the repo; re-run the restore proof whenever the backup procedure changes. Railway
volume backups / PITR remain unavailable until the workspace is upgraded to Pro — recommended
(next to the dumps) because it would automate daily backups and point-in-time recovery.

## G4 — isolated test DB: **PASS (09.12.2026)**

`TEST_DATABASE_URL` points at `callmax_crm_test` — a separate database on the Railway instance
(PostgreSQL isolates databases from each other). The guard in `backend/test/integration/setup.ts`
enforces the rule **by database name**: the name must end with `_test`; `railway` (prod) and
`callmax_dev` (shared dev) are rejected on any host. The real URL lives in the gitignored
`backend/.env`; `backend/.env.test.example` documents the format. CI uses its own postgres
service container (`callmax_test`).

## G3 — dev/prod contradiction: **RESOLVED**

Было: `README.md:142` и `AGENTS.md:4` (uncommitted-правки от 06.12.2026) утверждали «dev = prod, `migrate dev` применяет миграцию к prod-БД»; `.env.example:14-15` и живой URL — `callmax_dev`.

Проверено 09.12.2026: это **разные базы одного инстанса**. `migrate dev` применяет изменения **только к `callmax_dev`**; до prod доходит только `migrate deploy` на деплое. Противоречие устранено правкой `README.md` и `AGENTS.md` в этом же коммите; правило аддитивности и порядок отката сохранены.

## Task 3 — core schema expand (migration `20261209155638_crm_core_expand`): **PASS**

### SQL (generated, reviewed, then applied)

Generated with `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel
prisma/schema.prisma --shadow-database-url <shadow db> --script` (G8 — no `migrate dev` against an
unconfirmed DB). The generated script contains **only** `CREATE TABLE`, `ADD COLUMN`, `CREATE INDEX`,
`CREATE UNIQUE INDEX`, `ADD CONSTRAINT` — **no `DROP`, no `RENAME`, no data `UPDATE`**.

Additive changes:

- `Call.businessId TEXT NULL` + FK → `Business(id)` `ON DELETE SET NULL` (a call survives business
  deletion) + index.
- New tables `ServiceCategory`, `Specialization`, `StaffSpecialization`, `AppointmentStatus` — each
  tenant-owned (`businessId`), `@@unique([businessId,id])` as the composite-FK target,
  `AppointmentStatus` additionally `@@unique([businessId,key])` with
  `kind ∈ active|completed|cancelled`, `isFinal Boolean`, `sortOrder Int`.
- `StaffSpecialization` uses **same-business composite FKs** → `Employee(businessId,id)` and
  `Specialization(businessId,id)` (requires the new `Employee_businessId_id_key` unique index).
- `Employee` gained only the unique index `Employee(businessId,id)` — no column or data change.

### Rehearsal on the isolated DB (fresh apply from empty)

`callmax_crm_test` was dropped and recreated empty; `prisma migrate deploy` then applied the whole
chain (19 migrations) from scratch. `backend/test/integration/crm.migration-integrity.test.ts`
asserts: all 17 original tables present with their original columns, the 4 new tables present,
`Call.businessId` nullable (`is_nullable = YES`), and **0 rows** in every old CRM table after the
fresh apply.

### Applied to prod (via deploy)

Commit `3949861` → `git push origin crm-modernization-v2:main` → Railway deployment `09f4a812`
(**SUCCESS**); the service pre-deploy command `npx prisma migrate deploy` applied migration 19 to
prod.

| БД | tables | migrations | `Call.businessId` | CRM rows (Business/BusinessMember/Contact/Employee/Service/Vehicle/Appointment) |
|---|---|---|---|---|
| prod `railway` (после) | 22 | **19** | есть | **2 / 2 / 1 / 2 / 3 / 0 / 1 — совпадает с G1** |
| dev `callmax_dev` (после) | 22 | 19 | есть | 0 (dev пуст) |
| test `callmax_crm_test` | 22 | 19 | есть | 0 (свежий apply) |

Rollback point: `C:\Users\gel\Documents\callmax-db-backups\callmax-railway-2026-12-09-pre-task3.sql`
(54 KB, снят непосредственно перед деплоем; байт-в-байт совпадает с дампом G2 — прод не менялся).

Smoke test after deploy: `GET /healthz` → **200 `{"ok":true}`**; `GET /auth/me` → 401 (ожидаемо без
сессии) — сервис жив, схема совместима.

## Baseline (Task 0 Step 3): **GREEN**

| Пакет | Тесты | Сборка |
|---|---|---|
| backend | **55 файлов / 640 тестов — passed** | `npm run build` exit 0 |
| frontend | **8 файлов / 40 тестов — passed** | `npm run build` OK (367 kB) |

(План ожидал ~596 backend-тестов — фактически 640; расхождение в большую сторону, записано.)

## Baseline (Task 3): **GREEN**

| Пакет | Тесты | Сборка |
|---|---|---|
| backend | **59 файлов / 666 тестов — passed** | `npm run build` exit 0 |
| backend integration | **2 файла / 12 тестов — passed** (гард 7 + целостность миграции 5) | — |
| frontend | **10 файлов / 51 тест — passed** | `npm run build` OK, хэши бандла не изменились |

## G5 — `Employee.specialization` → `Specialization` mapping: **RESOLVED (10.12.2026, owner)**

Решение принято владельцем по фактическим данным прод (из дампа `callmax-railway-2026-12-09-pre-task3.sql`,
строки `Employee` не менялись с момента съёма):

- **Маппинг — точные строки, разбор по запятой, без fuzzy-слияния:** `marina` → две записи
  `Specialization` (`"Hair Styling"`, `"Hair Coloring"`) + две `StaffSpecialization`; `susana` →
  одна (`"Haircuts"`). Ключи — slug (`hair-styling`, `hair-coloring`, `haircuts`).
  Пустая/null специальность → строка пропускается (в прод таких нет, правило на будущее).
- **Транспорт бэкфилла — идемпотентная миграция** `<timestamp>_crm_backfill_catalog`
  (`INSERT ... WHERE NOT EXISTS` / `ON CONFLICT DO NOTHING`), применяется pre-deploy'ом
  `npx prisma migrate deploy`; перед деплоем — свежий логический дамп (G2-политика).
  Валидация до применения: `docs/crm-backfill-validation.sql` на изолированной копии, ноль аномалий.
- **`ServiceCategory` — бэкфилла нет:** у `Service` в прод нет поля категории, источник данных
  отсутствует → каталог остаётся пустым до появления источника (UI/шаблоны).
- **CRUD сотрудников НЕ переключается в Task 4:** `Employee.specialization` (String) остаётся
  источником истины, контракт 28/28 и фронтенд не меняются; `Specialization`/`StaffSpecialization`
  только заполняются seed'ом. Переключение CRUD на M2M (спека §4.2) — отдельный follow-up,
  не назначенный ни одним Task 4–12, зафиксировать в финальном отчёте Task 12.

## Gate status

| Gate | Статус |
|---|---|
| G1 | ✅ PASS (см. выше) |
| G2 | ✅ PASS — логический дамп + доказанный restore (09.12.2026) |
| G3 | ✅ RESOLVED (доки исправлены) |
| G4 | ✅ PASS — изолированная БД `callmax_crm_test`, гард по имени БД |
| G5 | ✅ RESOLVED (10.12.2026) — маппинг и транспорт бэкфилла записаны в раздел G5 выше |
| G6 | открыт — Task 11 (фиксация строк роутов и redirect-карты) |
| G7 | ✅ PASS — контракт 28/28 зафиксирован в `docs/crm-api-contract-v1.md` (Task 1) |
| G8 | ✅ соблюдён в Task 3 — SQL сгенерирован `migrate diff --script`, применение через `migrate deploy` только по подтверждённым БД |
