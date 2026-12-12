# CRM Modernization v2 — Final Implementation Report

Date: 2026-12-12 · Program commits: `c9fd574^..c26dc9e` (14 commits,
107 files, +9340/−948) · Report required by `core_crm_spec.md` §14.
Rollout/recovery procedure: `docs/crm-rollout-and-recovery.md`.

## 1. Summary of changes

The single-tenant CRM v1 was modernized into a multi-tenant platform:
businesses became first-class tenants with memberships, an industry/plan/
module entitlement system, durable templates applied atomically at business
creation, a persistent activity journal, an authorized agent tool layer with
trusted business context, durable execution guarantees (idempotency keys +
transactional outbox), and a frontend split into three application contexts
(dashboard, My Businesses/workspace, platform admin) with the legacy
`/dashboard/crm` URLs redirecting to the new routes.

## 2. Files and components created or modified

Representative (full diff: `git diff c9fd574^..c26dc9e`):

- **Backend CRM** (`backend/src/crm/`, 27 files): `routes/*` (businesses,
  contacts, employees, services, vehicles, journal), `modules/beauty/
  treatments.routes.ts`, `modules/auto/repair-orders.routes.ts`,
  `services/*` (authorization, membership/policy, apply-template),
  `settings/*` (business config, industry templates, validators),
  `agent/*` (tool registry, executor, idempotency, outbox, runtime wiring).
- **Backend admin** (`backend/src/admin/`): industries/modules/plans/templates
  routes behind `platformAdminGuard`.
- **Backend appointments** (`backend/src/appointments/routes.ts`): slots +
  appointment CRUD, business-scoped.
- **Frontend CRM** (`frontend/src/crm/`, 24 files): `api.ts` (30-method
  client), `pages/{MyBusinesses,CreateBusiness,Workspace}.tsx`,
  `components/workspace/*` (layout, module nav, overview, modules panel),
  reused tab components; superseded `CrmRoutes/CrmBusiness/CrmBusinesses`
  deleted.
- **Frontend admin** (`frontend/src/admin/`): token gate, layout/nav,
  Templates/Industries/Modules/Plans pages.
- **Schema/migrations** (`backend/prisma/`), **docs**
  (`crm-api-contract-v1.md`, `crm-rollout-and-recovery.md`, this report),
  **tests** (backend `test/crm.*`, `test/admin.*`; frontend
  `App.routes.test.tsx`, `vite.config.test.ts`, `crm/api.contract.test.ts`).

## 3. Database tables, fields, constraints, and migrations

8 program migrations (of 26 total in the chain), all additive:

| Migration | Contents |
|---|---|
| `20261209155638_crm_core_expand` | Core CRM expansion (business config/industry, members, contacts, staff, services, vehicles, appointments) |
| `20261210104500_crm_backfill_catalog` | Catalog backfill from existing `Business.config` (validated, G5) |
| `20261211113450_crm_modules` | `Industry`, `CrmModule`, `IndustryModule`, `CrmPlan`, `PlanModule`, `BusinessModule`; `Business.planId` FK (Restrict) |
| `20261211124630_crm_templates` | `CrmTemplate`, `CrmTemplateVersion`, `CrmTemplateModule`, `BusinessTemplate` |
| `20261211191048_crm_industry` | Industry catalog seeding/constraints |
| `20261211193146_crm_activity` | `Activity` journal table |
| `20261211201531_crm_agent_auth` | `AgentPermission` (per-agent tool grants) |
| `20261212103013_crm_idempotency` | `AgentIdempotencyKey`, `OutboxEvent` |

Notable constraints: composite `(businessId, xId) → (businessId, id)` FKs on
`TreatmentRecord`/`RepairOrder` (Task 7 backstop); `Call.businessId` nullable
FK (`SetNull`); `@@unique([businessId, id])` on referenced entities. No
compatibility views were created in any migration.

## 4. API endpoints and service contracts added or modified

Contract v1 (`docs/crm-api-contract-v1.md`), 30 paths, machine-checked by
`frontend/src/crm/api.contract.test.ts` and re-verified against the backend
route list in Task 12 (30/30 present):

- Businesses: `GET|POST /api/businesses` (POST accepts optional
  `templateVersionId`), `PUT /api/businesses/:id`, `PUT …/config`,
  `GET …/modules`, `GET …/agents`, `POST …/agents/:agentId/assign`
- `GET /api/templates` (Task 11: published templates + latest version)
- CRUD: contacts, employees, services, vehicles; appointments + slots;
  `GET …/journal`

Backend-only (explicitly recorded outside the client contract): treatments
and repair-orders CRUD (8 paths, Task 7), agent permissions
`GET|PUT /api/agents/:id/permissions` (Task 9), and the admin API
`GET /api/admin/industries|modules|plans|templates`,
`POST /api/admin/templates`, `PATCH …/:id/publish|archive`,
`GET …/:id/versions` (Tasks 6/11, `platformAdminGuard`).

## 5. Module and permission changes

- Central module registry (contacts, staff, services, vehicles, appointments,
  treatments, repair_orders, journal) with industry applicability and plans
  bundling module keys; `BusinessModule` records per-business enablement.
- `evaluateModules` is the single backend authority for
  allowed/denied + reason (e.g. `not_in_plan`); the workspace nav renders
  only allowed modules that have pages, and the Enabled-modules page shows
  denials with their reason.
- Entitlements ≠ permissions: plan/module checks gate *access*;
  `BusinessMember` (owner) gates *membership*; per-agent `AgentPermission`
  grants (deny-by-default, full-replace PUT) gate *agent tool use*.

## 6. AI agent integration changes

- CRM tools exposed to the bridge only when the agent is bound to a business;
  unbound agents keep exactly `["end_call"]` (verified in
  `crm.agent-runtime.test.ts`); bound agents get `end_call` plus CRM tools.
- Executor runs every tool under a trusted server-side context
  (agentId, businessId, callId, correlationId, principal) — never
  client-supplied tenancy.
- Task 10: mutating tools execute inside a transaction with a durable
  idempotency key (conflicting reuse → `idempotency_conflict`; failure →
  full rollback → explicit retry re-executes) and enqueue outbox events in
  the same transaction (at-least-once delivery, attempts persisted before
  rethrow).

## 7. Tests executed and their actual results (2026-12-12)

| Check | Result |
|---|---|
| `prisma validate` | schema valid |
| `prisma migrate status` (dev, after `migrate deploy`) | 26/26 up to date |
| Backend `npm test` | **70 files / 818 tests passed** |
| Backend `npm run test:integration` | **2 files / 12 tests passed** |
| Backend `npm run build` | exit 0 |
| Frontend `npm test` | **12 files / 61 tests passed** |
| Frontend `npm run build` | exit 0 |
| Schema drift (`db pull --print` vs `schema.prisma`) | **NO DRIFT** — 38 models identical (dev DB) |
| Contract re-check (30 paths vs 89 backend routes scanned) | 30/30 present; 8 backend-only paths enumerated in contract doc |
| Migration rehearsal — from empty scratch DB | 26/26 applied; status up to date; NO DRIFT |
| Migration rehearsal — restored prod copy (pre-Task-10 dump) | pending migration only; counts unchanged (Business 3, Contact 1, Appointment 1, Call 3, Activity 1); 26/26; NO DRIFT |
| Live prod smoke | `/healthz` ok; `/api/templates` → 401; `/api/admin/templates` → 403 (no token and wrong token) |

Manual journeys (Step 3) — evidence mapping:

- Deep link / refresh: `App.routes.test.tsx` opens contacts directly at
  `/businesses/b1/crm/contacts` (fresh mount ≡ refresh).
- Business switch clears state: switch test asserts b2 data loads and b1
  contacts are gone (`key={businessId}` remount).
- Two-business isolation: backend membership/scope suites + integration
  tests (12) + switch test.
- Create New CRM from published template: `crm.business-creation.test.ts`
  (explicit `templateVersionId`, unpublished/industry/entitlement rejections)
  + wizard routing in `App.routes.test.tsx`.
- Disabled module: nav test (denied `appointments`/`not_in_plan` not linked)
  + Enabled-modules page lists the reason.
- Agent tool auth/idempotency: Task 9/10 suites (grants deny-by-default;
  idempotency conflict/rollback/retry; outbox at-least-once).
- Admin denial: frontend gate test + live prod 403s above.
- Voice regression: **automated evidence only** (see §8) —
  `voice.byoBridge.test.ts` end_call suite, `voice.chat.test.ts`,
  `crm.agent-runtime.test.ts` (end_call + CRM tool in one call).

## 8. Known limitations, unresolved issues, and follow-ups

- **No live inbound voice call was placed during verification** (no telephony
  access in the verification environment). Voice-path regression rests on
  the automated suites listed in §7; a real call with `end_call` plus one CRM
  tool remains a manual follow-up before relying on it operationally.
- **Admin token storage:** the platform-admin UI keeps the static
  `ADMIN_TOKEN` bearer in `sessionStorage` (XSS-readable). This matches the
  Task 6 backend token model and the backend guard stays authoritative, but
  an HttpOnly-cookie admin login would be a worthwhile separate feature.
- **Industry-module UIs:** treatments and repair-orders have backend CRUD but
  no frontend pages (vehicles likewise has no workspace page yet); they
  surface only on the Enabled-modules page. Agent-permissions endpoints also
  have no frontend UI.
- **Composite FKs** exist only where Task 7 added them; core tables rely on
  application-level business scoping (deferred decision — see
  `crm-rollout-and-recovery.md`).
- **Dependency audit:** `npm audit` in `frontend/` reports 4 pre-existing
  vulnerabilities (react-router / vite chain; 1 moderate, 3 high) that
  predate this program. `npm audit fix` is available as a separate,
  explicitly-approved change.
- Two backend suites (`twilio.tts-wiring`, `voice.byoBridge`) have been
  flaky under heavy parallel load historically; both passed in the full
  Task 12 run.
