# CRM rollout and recovery

Program: `crm-modernization-v2` (Tasks 1–12). Executed and verified
2026-12-12. Final verification report: `docs/crm-final-report.md`.

## Deploy order

1. **Backup first (gate G2).** Fresh `pg_dump` of prod before any migration,
   to a file outside the repo, e.g.
   `callmax-db-backups/callmax-railway-<date>-pre-task<N>.sql`. Verify the
   dump restores (rehearsal below) — an unverified dump is not a backup.
2. **Migrations** via `prisma migrate deploy` (never `migrate dev` against
   prod). One task = one migration = one deploy. Review SQL beforehand with
   `prisma migrate diff --script` or `migrate dev --create-only`.
3. **Backend**, then **frontend**. Backend-first keeps old clients working
   against new endpoints; the frontend's legacy redirects
   (`/dashboard/crm` → `/businesses`, `/dashboard/crm/:businessId` →
   `/businesses/:businessId/crm`) make the route switch safe for bookmarks.

## Rollback

- **Code:** `git revert <task commit>` + redeploy (backend, then frontend).
  Every task is a single commit, so revert granularity matches deploy
  granularity.
- **Database:** restore the verified pre-deploy dump. **No down-migration is
  assumed safe** — none of the CRM migrations have hand-written downs, and
  several are data-backfilling. Restoring the dump means losing writes made
  after the backup; prefer code revert when the schema change is additive
  (all CRM migrations to date are additive: new tables/columns/indexes,
  nullable additions only).
- **Idempotency/outbox (Task 10):** reverting code leaves
  `AgentIdempotencyKey` / `OutboxEvent` tables harmlessly in place; the old
  executor simply stops reading them. No data migration needed on rollback.

## Compatibility notes

- **No compatibility views were created, so none need dropping.** The
  modernization changed tables and routes in place; there are no
  `CREATE VIEW` compatibility shims in any migration to unwind on rollback.
- **Composite-FK decision (deferred from Task 4, landed Task 7):**
  `(businessId, xId) → (businessId, id)` composite foreign keys exist on
  `TreatmentRecord` and `RepairOrder` (contact/vehicle/appointment/employee/
  service) as a database backstop requiring `@@unique([businessId, id])` on
  the referenced tables. All other business-owned entities rely on
  application-level scoping (`requireMembership`, `assertSameBusiness`,
  business-scoped Prisma queries). The deferred decision was to not retrofit
  composite FKs onto the pre-existing core tables (Contact, Employee,
  Service, Appointment, Vehicle) in this program; revisit if a cross-tenant
  write path is ever found that bypasses the service layer, or if
  `StaffSpecialization`'s existing composite FK set the precedent to extend.

## Migration rehearsal (Task 12, 2026-12-12)

No migration test may target prod. Both rehearsals ran on scratch databases
on the dev/test Postgres instance (`callmax_t12_empty`, `callmax_t12_prod`),
removed afterwards. Results:

- **From empty:** `migrate deploy` applied all 26 migrations;
  `migrate status` → "Database schema is up to date";
  `db pull --print` vs `schema.prisma` → **NO DRIFT** (38 models identical
  after normalizing introspection formatting).
- **From restored prod copy:** restored
  `callmax-railway-2026-12-12-pre-task10.sql` (25 migrations applied,
  Business 3 / Contact 1 / Appointment 1 / Call 3 / Activity 1), then
  `migrate deploy` applied only the pending
  `20261212103013_crm_idempotency`; row counts unchanged after;
  `migrate status` → 26/26; `db pull` → **NO DRIFT**.
- Dev database (`callmax_dev`) likewise brought to 26/26 via
  `migrate deploy` during verification; prod already at 26/26 (Task 10).

## Post-deploy smoke checks

- `GET /healthz` → `{"ok":true}`
- `GET /api/templates` without a session → 401 (session guard)
- `GET /api/admin/templates` without/with a wrong bearer token → 403
  (`platformAdminGuard`)
- Frontend: `/businesses`, deep link `/businesses/:id/crm/contacts`,
  legacy `/dashboard/crm` redirect, `/admin/*` token gate.
