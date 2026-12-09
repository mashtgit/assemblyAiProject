from pathlib import Path

# Database Modernization & Migration Strategy

**Document type:** Database evolution plan  
**Status:** Target strategy aligned with the approved CRM architecture and the supplied current-state database audit  
**Stack:** PostgreSQL, Prisma ORM 6.x, Fastify, TypeScript, Railway

---

## 1. Purpose

This document defines how to evolve the existing CallMax database so it supports the target multi-tenant CRM architecture, CRM templates, industry extensions, and securely integrated AI Phone Agents.

This is an **evolution plan**, not an instruction to drop the existing schema and recreate the database.

The existing database contains important production functionality outside CRM: user identity, Twilio accounts and phone numbers, SaaS number pool, LLM/TTS configuration, agents, and call records. These domains must be preserved and migrated only when a specific, justified change is required.

The implementation agent must inspect the repository and current database again before writing migrations. The uploaded database audit is a baseline, not proof that production has the same state.

## 2. Verified baseline supplied for this plan

The supplied audit reports the following state as of 2026-12-09:

- PostgreSQL, Prisma ORM 6.19.3 installed (package declaration `^6.8.2`).
- Prisma schema: `backend/prisma/schema.prisma`.
- 18 existing migrations.
- 17 existing Prisma models in schema `public`.
- Physical table and column names currently match Prisma model/field names; no `@map`/`@@map` conventions are used.
- Current CRM migration: `20261206063741_crm_v1`.
- `prisma migrate status` and `prisma db pull --print` were reported up to date against database `callmax_dev`.
- Production database state was not verified by that audit.
- Existing CRM models: `Business`, `BusinessMember`, `Contact`, `Employee`, `Service`, `Vehicle`, `Appointment`.
- `Agent` already has a `businessId` relation to `Business`.
- Existing CRM membership check uses `BusinessMember` / `requireMembership`.
- Existing CRM model includes `Business.config` JSON configuration.
- Existing `Employee.specialization` is a nullable string.
- Existing `Appointment` has optional `vehicleId`, alongside contact, employee and service references.
- Existing CRM has no complete persisted template/version lifecycle documented in the baseline.
- Existing Prisma project did not use `$transaction` at the time of the audit.
- The audit describes multiple string-based logical references without database FKs in telephony/LLM/TTS/agent configuration.

**Important:** verify every item above against the live target environment and current repository before implementation. Do not assume the audit's `callmax_dev` is production, staging, or the database currently used by Railway.

## 3. Non-negotiable migration principles

1. **Preserve existing data and behavior.** No full schema reset, table recreation, or destructive cleanup as a shortcut.
2. **Additive first.** Prefer adding nullable columns, tables, indexes, and constraints before backfills and later tightening constraints.
3. **One source of truth.** Reuse existing models and services; do not create duplicate Business, Contact, Staff, Subscription, Agent, or Appointment concepts.
4. **Tenant integrity.** Business-owned records must not reference records from another business.
5. **Separate concerns.** Industry compatibility, plan entitlement, business module activation, human permissions, and agent permissions are distinct.
6. **No speculative tables.** Add only entities required by the approved initial product scope or existing functionality.
7. **Review SQL.** Inspect every generated migration and any handwritten SQL, especially backfills, constraint changes, table renames, and deletes.
8. **Safe rollout.** Use expand → backfill → validate → enforce → contract. Do not remove legacy fields until all application versions and data have migrated.
9. **Isolated tests.** Tests and migration rehearsals must never mutate a shared production database.
10. **No assumptions about exactly-once external delivery.** Use durable idempotency and outbox/retry patterns with provider support where available.

---

## 4. Target database domains

The existing 17-model database is the foundation. The target design should organize it into these logical domains without requiring physical PostgreSQL schemas or table prefixes unless there is a demonstrated need.

### 4.1 Preserve existing platform domains

Keep and maintain existing functionality for:

- Identity: `User`.
- Telephony: `TwilioAccount`, `PhoneNumber`, `SaasNumber`, `CarrierForwardCode`.
- LLM/TTS: `ExternalLlmModel`, `GatewayLlmModel`, `TtsConfig`.
- Agents and calls: `Agent`, `Call`.

Do not rename or redesign these domains merely to make the schema look more uniform. Any change to their ownership, retention, FK behavior, or identifiers must be separately justified and regression-tested.

### 4.2 Core CRM

Reuse existing models:

| Existing model | Target responsibility | Planned action |
|---|---|---|
| `Business` | Tenant/business profile and settings | Retain; clarify ownership and template/subscription relationships |
| `BusinessMember` | Human user membership and role in a business | Retain as the canonical human access relationship |
| `Contact` | Business customer/contact | Retain; review phone uniqueness and add tenant-safe relations |
| `Employee` | Staff member/service provider | Retain initially; treat as the existing Staff domain entity, avoid duplicate table |
| `Service` | Business service | Retain; add category relation only if required |
| `Appointment` | Booking/scheduled visit | Retain; strengthen tenant-safe references and lifecycle |
| `Vehicle` | Auto-service vehicle | Retain as an industry extension; keep out of generic Core relationships where possible |

Initial Core capabilities: business settings, contacts, staff, services, appointments, activity journal, and workspace configuration.

### 4.3 Initial industry extensions

**Beauty Salon**
- Add specialization catalog and staff-to-specialization assignment.
- Add treatment history only if the product needs a distinct record beyond existing appointments/activity.
- Reuse `Contact`, `Employee`, `Service`, and `Appointment`.

**Auto Service**
- Retain/reuse `Vehicle`.
- Add `RepairOrder` / `WorkOrder` for actual repair work.
- Reuse Contact and Staff.
- Do not equate an Appointment with a Repair Order.

**Defer unless separately approved:** diagnostics, parts, inventory, packages, customer memberships, advanced stock control.

---

## 5. Required schema changes by area

The names below are logical target names. Before implementing, inspect existing naming conventions and any existing equivalent models. Prefer adapting an existing model over creating a duplicate. Keep the current PascalCase physical naming convention unless a deliberate, reviewed naming migration is approved.

### 5.1 Business ownership and membership

Current baseline has both `Business.userId` and `BusinessMember`. The audit says membership is the actual access source and `userId` is the creator.

Target rules:

- `BusinessMember` is the canonical source of human access and role.
- Preserve `Business.userId` as creator/legacy ownership metadata if existing code or data depends on it; do not treat it as a second authorization source.
- Decide whether `Business.userId` remains permanently as `createdByUserId` semantics or is eventually renamed. A rename is optional and should not be done solely for aesthetics.
- Ensure business creation creates the Business and its initial owner membership consistently.
- Define role values and future membership lifecycle (invite, accept, revoke) before adding complexity.
- Enforce unique `(businessId, userId)` as already present.

Do not create another business-owner table.

### 5.2 Staff specialization model

Current `Employee.specialization` is a free-form nullable string. It must not be confused with service categories.

Target conceptual model:

- `Specialization`: business-scoped list of expertise/qualifications.
- `EmployeeSpecialization` (or `StaffSpecialization`): join table between Employee and Specialization.
- `ServiceCategory`: independent classification of Service records.
- Optional `Service.categoryId` relationship only if service categorization is part of the approved UI/domain scope.

Do **not** use `serviceCategoryId` as the employee specialization reference. Do not automatically map existing free-form `Employee.specialization` values to ServiceCategory.

Migration approach:
1. Add specialization tables and constraints.
2. Inspect existing `Employee.specialization` values.
3. Normalize exact/near-duplicate values using a reviewed mapping.
4. Create business-scoped Specialization rows and EmployeeSpecialization links.
5. Preserve original strings until backfill is validated and all code has moved.
6. Only later deprecate the old string field; do not drop it in the same migration that introduces the replacement.

If the business has no need for a separate catalog yet, a simpler `Employee.specialization` string may remain temporarily. Do not create empty abstraction tables without a real use case.

### 5.3 Service categories

If categories are required:
- Add `ServiceCategory` as a business-scoped entity.
- Add optional `Service.categoryId` or a join table if a service can belong to multiple categories.
- Add tenant-safe FK from Service to ServiceCategory.
- Seed categories only from verified template defaults or explicit user choices.

ServiceCategory classifies services; it does not describe staff qualifications.

### 5.4 Appointments and industry coupling

Current `Appointment.vehicleId` is optional. This creates a direct dependency from a general booking entity to an Auto Service entity.

Target decision:
- Prefer removing generic `vehicleId` coupling from Appointment if vehicle association belongs specifically to Auto Service workflows.
- If an appointment in Auto Service genuinely needs to identify a vehicle, use a deliberate industry-aware association or keep the nullable FK only if it remains semantically valid for the product and does not complicate Core.
- Do not remove the current field until all existing appointment data and application usage are migrated.
- A RepairOrder should have its own explicit relationship to Business, Contact, Vehicle, and relevant Staff/Appointment records.

Appointment remains a booking. RepairOrder/WorkOrder represents actual work.

### 5.5 Activity Journal

The current audit indicates journal behavior is implemented through routes and reads from existing entities/calls; verify whether a persistent activity table already exists before adding one.

If no durable event table exists, add a business-scoped activity model with fields conceptually equivalent to:

- `id`
- `businessId`
- `actorType` (`user`, `agent`, `system`)
- `actorUserId` nullable
- `actorAgentId` nullable
- `eventType`
- `entityType`
- `entityId`
- `summary` or structured `metadata`
- `createdAt`

Use JSON for structured metadata only where useful; do not store unrestricted sensitive call transcripts or credentials in the activity record.

Keep business-visible activity history distinct from technical/security logs, which may need different retention and access policies.

### 5.6 CRM Templates and versioning

The existing `Business.config` JSON and `src/crm/templates` configuration may be reusable. Inspect the code before adding persistence. Do not mistake an in-code template registry or a JSON config field for a complete versioned template system.

The target system must durably support:

- Template identity.
- Industry compatibility.
- Lifecycle: draft, published, archived.
- Immutable published versions or equivalent version snapshots.
- Default modules and module configuration.
- Business defaults (service categories, appointment settings, working hours, specializations where appropriate).
- Business-to-applied-template/version relationship.
- Template application history/audit where needed.

Suggested logical model set (adapt names and normalization after repository inspection):

| Logical entity | Purpose |
|---|---|
| `CrmTemplate` | Stable template identity, industry, lifecycle metadata |
| `CrmTemplateVersion` | Versioned, publishable immutable configuration |
| `CrmTemplateModule` or versioned module config | Modules and their default settings for a version |
| `BusinessTemplate` / applied-template reference | Which template version initialized a business |
| `TemplateApplication` (optional) | Application/upgrade history and result |

Avoid storing all version data only in a mutable JSON field. JSONB can hold versioned configuration payloads, but identity, lifecycle, version uniqueness, compatibility, and business application must be queryable and constrained.

Applying a template must create business-owned defaults/configuration. Existing businesses must not silently change when a global template is edited or republished.

### 5.7 Module registry, business activation, and plans

Inspect the existing subscription/usage-limit implementation first. Do not introduce a parallel billing system.

The target model must distinguish:

- Module registry: what modules exist.
- Industry compatibility: which industries support each module.
- Plan entitlement: which modules/features a subscription permits.
- Business activation: which permitted modules this business has enabled.
- Human user permissions: what a member may do.
- Agent permissions: what a specific AI agent may do.

Possible logical entities, only if equivalent functionality does not already exist:

- `CrmModule`
- `IndustryModule` (or compatibility configuration)
- `Plan` / `PlanModule` (reuse existing subscription models if present)
- `BusinessModule`
- Business subscription relationship (reuse existing subscription model if present)

Do not create a new `SubscriptionPlan` family until existing plan/limits code has been mapped and a migration path approved.

### 5.8 Agent assignment and authorization

Current `Agent` already has `businessId`; preserve it as the primary business assignment unless inspection reveals a real multi-business-per-agent requirement.

The product flow is: a user creates/configures a phone agent in Dashboard, chooses an industry, assigns it to a business, configures prompt/voice/model/capabilities, and the agent receives calls and invokes CRM tools.

Target requirements:

- `Agent` remains the configuration entity.
- Agent identity and business assignment are resolved by the backend from trusted call/runtime context.
- Human permissions through `BusinessMember` must not be reused as agent permissions.
- Agent permissions/capabilities must be separately represented or derived from an explicit, auditable configuration.
- Every tool execution checks: agent exists, is active/published as required, is assigned to the business, tool is enabled, module is compatible/active, plan permits the capability, and referenced records belong to the same business.
- System Prompt is not an authorization boundary.
- Never trust LLM-supplied `agentId`, `businessId`, permissions, role, or ownership values.
- AI tools must call shared CRM services; no direct database writes in tool handlers.

Potential logical entity:
- `AgentPermission` or `AgentCapability` with `agentId`, capability/action, enabled state, and audit timestamps.

If capabilities are already safely stored in a versioned `Agent.publishedConfig`, it may be appropriate to keep configuration there and enforce it through backend policy. A separate table is not mandatory merely for normalization. The important requirement is authoritative, validated, auditable permissions.

### 5.9 Agent tool execution audit

Add a persistent tool execution log if no equivalent exists.

Logical fields:
- `id`
- `businessId`
- `agentId`
- `callId` nullable
- `toolName`
- `correlationId` / request ID
- sanitized input or safe payload reference
- status (`started`, `succeeded`, `failed`, etc.)
- error classification
- result reference or safe result summary
- timestamps
- idempotency record reference where useful

Use a tenant-safe relationship to Agent and Call where practical. Define retention, redaction, and access policy. Do not store secrets or unnecessary caller PII.

### 5.10 Idempotency

Idempotency is separate from the tool execution audit.

Add a durable idempotency store (or reuse a general existing implementation if present) for side-effecting operations.

Logical fields:
- `id`
- `businessId`
- `scope` / operation name
- `idempotencyKey`
- `requestHash`
- `status` (`in_progress`, `completed`, `failed` as required)
- stored result or result reference
- created/updated/completed timestamps
- optional expiration/retention metadata

Required uniqueness: a unique constraint over the correct tenant/operation scope and key. Final key scope must be chosen from actual tool invocation semantics; it may include `businessId`, principal/agent, operation, and key. Do not use only `callId` if one call can contain multiple distinct operations.

Behavior:
- Same key + same payload + completed → return stored outcome without repeating mutation.
- Same key + same payload + in progress → do not execute a parallel duplicate.
- Same key + different payload → conflict.
- Failed operation → retry only according to an explicit safe retry policy.
- Persist the business mutation and completed idempotency result atomically for database-local operations.

`agent_tool_executions` may contain multiple attempt rows for observability. It must not have a uniqueness constraint that prevents logging retries. The idempotency store prevents duplicate logical side effects.

For external SMS/email/provider actions, use a durable Outbox pattern and provider idempotency where supported. A PostgreSQL transaction alone cannot guarantee exactly-once external delivery.

### 5.11 Repair Orders / Work Orders

Add only for the Auto Service initial scope if the product needs operational repair tracking.

Conceptual fields may include:
- `id`, `businessId`
- `contactId`, `vehicleId`
- optional `appointmentId`
- assigned staff/technician references
- order number/reference
- status and lifecycle timestamps
- complaint/diagnosis/work summary
- estimate/final totals if in approved scope
- created/updated timestamps

Use business-scoped foreign keys. Do not overload Appointment with repair execution details. Diagnostics and parts/inventory remain later scope.

---

## 6. Tenant-safe relational integrity

Application-level `businessId` filtering is necessary but insufficient by itself.

### 6.1 Composite-key pattern

For business-owned entities, add a unique candidate key `(businessId, id)` where needed. Child tables should reference parent records using both `businessId` and parent ID.

Conceptual example:

```sql
-- Parent candidate key
UNIQUE ("businessId", "id")

-- Child relationship
FOREIGN KEY ("businessId", "contactId")
REFERENCES "Contact" ("businessId", "id")
```

This prevents a row in Business A from referencing a Contact in Business B even if application validation is accidentally omitted.

Apply to relevant relationships, including:
- Appointment → Contact, Employee, Service.
- Vehicle → Contact.
- RepairOrder → Contact, Vehicle, Staff, Appointment.
- EmployeeSpecialization → Employee, Specialization.
- Service → ServiceCategory.
- Activity → business-owned actor/entity references where modeled relationally.
- Agent → Business assignment and agent-owned tenant records as appropriate.

### 6.2 Prisma implementation notes

- Inspect Prisma 6 support for the intended compound `@@unique` and relation `fields`/`references` definitions.
- Keep primary IDs if existing application APIs depend on them; composite unique keys can be added as alternate candidate keys.
- Create referenced unique constraints before composite foreign keys.
- Review generated SQL and migration ordering.
- If a particular relation cannot be represented safely with Prisma's relation model, use carefully reviewed SQL constraints plus documented application validation; do not silently omit tenant integrity.
- Avoid adding a database RLS policy unless connection/session tenant context can be set safely and consistently for every request and background job. RLS is optional additional defense, not a substitute for explicit application authorization.

### 6.3 Data validation before adding constraints

Before adding each composite FK:
1. Query for rows whose referenced record is missing.
2. Query for rows where child and parent `businessId` differ.
3. Export/report offending IDs without exposing unnecessary PII.
4. Resolve each anomaly through an approved data repair.
5. Re-run validation and require zero invalid rows.
6. Add the constraint.
7. Verify it rejects a deliberate cross-tenant reference in an isolated test database.

Do not delete or reassign anomalous records automatically without a reviewed mapping.

---

## 7. Review existing constraints and fields

The following are review items, not automatic instructions to change behavior.

| Existing item | Risk / question | Required action |
|---|---|---|
| `Business.userId` plus `BusinessMember` | Two apparent ownership concepts | Keep membership as authorization source; document `userId` as creator/legacy metadata |
| `Contact @@unique([businessId, phone])` | May reject shared/family numbers or duplicate/null use cases | Confirm product rule and existing data before changing |
| `Employee.specialization` | Free-form value conflates expertise with service categories | Backfill into separate specialization model only after mapping |
| `Appointment.vehicleId` | Generic Core entity depends on Auto concept | Decide whether to keep temporarily or migrate to Auto-specific relation |
| Appointment FK relations | Current FKs do not necessarily enforce same-business ownership | Add composite tenant-safe constraints after anomaly checks |
| `Call.phoneNumberId` | Audit reports indexed logical reference without FK | Decide retention/deletion semantics; historical calls may need to preserve the number reference |
| `SaasNumber.assignedUserId` | Logical User reference without FK | Add FK only after verifying lifecycle and deletion semantics |
| `Agent.llmGatewayModelId` | Logical reference to gateway model without FK | Preserve intentional registry behavior or add FK with safe model-retirement strategy |
| `Agent.ttsVoices` JSON keys | References TTS configuration IDs without relational FK | Validate config IDs in application; normalize only if there is a concrete need |
| `TtsConfig.fallbackPipelineId` | Self-reference stored as string | Consider self-FK only after verifying seeded/config lifecycle |
| `TwilioAccount`/`Agent` recording config strings | External/config references not represented as models | Do not invent tables until the referenced configuration provider is understood |
| Index on appointment status | Actual field is currently `status`, not `statusId` | Match indexes to real fields and query plans; do not copy an incorrect proposed index |
| `onDelete` rules | Cascade/Restrict/SetNull affect important data | Review retention and legal/audit requirements before changing |

---

## 8. Migration sequence

Implement in small migrations. Exact migration count and names are determined by the coding agent after repository inspection.

### Phase 0 — Re-audit and environment safety

- Re-read `schema.prisma`, all 18 migration SQL files, package scripts, Prisma version, and relevant service/route code.
- Confirm actual Railway service and database mapping for local, dev, staging, and production.
- Check `DATABASE_URL` target without printing credentials.
- Confirm whether the audit's `callmax_dev` is still the current dev target.
- Inspect `Business.config`, `src/crm/templates`, subscription/limits code, Agent published config, and phone-call/tool lifecycle.
- Take a backup and prove restoration into an isolated database.
- Ensure tests use a dedicated test database.

**No schema mutation in this phase.**

### Phase 1 — Expand Core schema

- Add candidate unique keys `(businessId, id)` to relevant existing tenant tables.
- Add new independent Specialization/EmployeeSpecialization models if approved.
- Add ServiceCategory only if needed.
- Add Activity Journal persistence only if no equivalent durable table exists.
- Add RepairOrder/WorkOrder only for approved Auto Service scope.
- Add necessary nullable fields/relations first.
- Do not rename or drop existing columns yet.

### Phase 2 — Backfill and validate tenant relationships

- Backfill specialization data from `Employee.specialization` using an explicit mapping.
- Backfill any new categories/defaults only from verified source data.
- Validate all existing Appointment, Vehicle, and other tenant relationships.
- Repair cross-business/missing references through reviewed scripts.
- Add composite foreign keys only after validation passes.
- Add indexes required by actual query patterns.

### Phase 3 — CRM Template persistence

- Add template identity and version persistence.
- Add draft/published/archived lifecycle.
- Store industry compatibility and versioned module/config defaults.
- Add Business-to-applied-template/version relation.
- Implement transactional/safely resumable template application.
- Keep `Business.config` compatible during transition; define whether it remains the effective business configuration or is gradually replaced by normalized settings.
- Ensure published template versions are immutable.
- Add explicit opt-in upgrade/application history; never silently overwrite business customizations.

### Phase 4 — Module registry and plan linkage

- Reuse existing subscription/limits models and logic.
- Add missing module registry/industry compatibility/business activation persistence only where needed.
- Ensure Business has a clear applicable subscription/plan relationship.
- Keep plan entitlement separate from module activation and user/agent permissions.
- Centralize policy evaluation in backend services.

### Phase 5 — Agent authorization and execution audit

- Keep existing `Agent` identity/configuration and `Agent.businessId` assignment.
- Decide whether permissions live in a normalized `AgentPermission` table, published configuration, or a combination. The backend policy layer must be authoritative regardless of storage choice.
- Add execution audit persistence if no equivalent exists.
- Add tenant-safe relations from execution records to Agent, Business, and Call where appropriate.
- Add privacy-safe input/result summaries and retention rules.
- Do not treat System Prompt as access control.

### Phase 6 — Idempotency and outbox

- Add durable idempotency records with unique scoped keys and request hashes.
- Keep execution audit rows separate.
- Use database transactions to atomically commit CRM mutation and idempotency result.
- Add outbox persistence for asynchronous external side effects if not already present.
- Implement retry state and provider idempotency integration where available.

### Phase 7 — Contract/deprecation

Only after all application code has migrated and compatibility has been proven:
- Stop writing deprecated fields.
- Remove old `Employee.specialization` only if all values are migrated and no code depends on it.
- Remove `Appointment.vehicleId` only if the approved Auto Service model replaces it and all data is migrated.
- Remove obsolete template/config fields only after a documented compatibility window.
- Do not rename physical tables merely for stylistic consistency.

### Phase 8 — Release verification

- Run schema validation and Prisma client generation.
- Run unit, integration, tenant-isolation, agent-authorization, idempotency, template, and regression tests.
- Rehearse the full migration chain on a restored production copy.
- Review SQL and data diffs.
- Deploy expand migrations before dependent application code.
- Verify business data counts, relationships, agent/call behavior, telephony, and CRM workflows after deployment.
- Keep a recovery plan and record the migration version deployed.

---

## 9. Transaction requirements

The baseline audit reports no existing use of `prisma.$transaction`. The target architecture requires transactions for workflows where partial writes would leave inconsistent state.

Introduce transactions deliberately for:
- Business creation + owner membership + template application.
- Appointment creation/update + associated idempotency result + activity event where appropriate.
- RepairOrder creation with its initial related records.
- Template application and recording of applied version.
- Database-local agent tool side effects + idempotency result.
- Outbox event creation together with the business mutation.

Keep external API calls (Twilio, SMS/email providers, LLM/TTS providers) outside long-running database transactions. Use an outbox/state machine for reliable asynchronous delivery.

Use Prisma interactive or batch transactions as appropriate; keep transactions short and avoid holding locks while waiting for network calls.

---

## 10. Data retention and privacy

The existing `Call` model contains sensitive call data such as transcripts, caller details, and recording references.

- Preserve existing call and recording behavior during CRM changes.
- Do not copy full transcripts into Activity Journal or tool execution logs.
- Define retention and deletion policies for transcripts, recordings, tool inputs/results, and audit data.
- Redact API keys, auth tokens, phone numbers, and other unnecessary sensitive data from logs.
- Ensure business members can access only call/agent records authorized for their business and role.
- Preserve historical references when deleting phone numbers or agents if required for auditability.
- Use explicit retention/soft-delete policies where hard deletion would destroy required history.

---

## 11. Required database test matrix

### Schema and migration
- Fresh database can apply the full migration chain.
- Existing database upgrades without data loss.
- Migration succeeds on a restored production copy.
- Prisma schema and actual database are in sync.
- No migration test targets production.

### Tenant integrity
- Business A cannot reference Contact/Employee/Service/Vehicle from Business B.
- Composite constraints reject cross-business references at the database layer.
- Every API read/write is scoped to authorized business.
- Business switching cannot leak stale records.

### Templates
- Only published compatible versions are selectable.
- Template version applied to a Business is recorded.
- Applying a template creates business-owned defaults.
- Editing/publishing a new version does not mutate existing businesses.
- Business customizations survive template updates.

### Agent authorization
- Inactive/unassigned agent cannot execute tools.
- Agent cannot call an ungranted tool.
- Agent cannot bypass module or plan restrictions.
- LLM-supplied foreign `businessId` or record IDs are rejected.
- Agent and human permissions are checked independently.
- All tool writes use shared CRM business logic.

### Idempotency
- Same key and same payload returns the original result after success.
- Concurrent requests with same key do not create duplicate mutations.
- Same key with different payload is rejected.
- Retry after timeout-after-commit returns the committed result.
- Failed operations follow documented retry policy.
- Multiple execution attempts can be logged while one logical side effect occurs.
- External notifications use outbox/retry/provider deduplication where available.

### Regression
- Google OAuth and User lifecycle.
- Twilio account and phone number management.
- SaaS number pool allocation/release.
- Agent draft/publish/runtime configuration.
- LLM/TTS selection and fallback behavior.
- Inbound/outbound call lifecycle, recording, transcript, cost, and retention.
- Existing CRM CRUD and appointment scheduling.

---

## 12. Definition of Done

Database modernization is complete only when:

- Existing identity, telephony, LLM/TTS, Agent, and Call data and behavior remain intact.
- Core CRM entities are reused across industries.
- Staff specializations and service categories are independent concepts.
- Appointment and RepairOrder remain distinct.
- CRM Templates have durable persistence, lifecycle, versioning, and safe application.
- Business ownership/membership has one documented authorization source of truth.
- Tenant-safe relational constraints prevent cross-business references where practical.
- Module compatibility, plan entitlement, business activation, user permissions, and agent permissions remain distinct.
- Agent tool executions are authorized by backend policy and audited.
- Side-effecting tool operations have durable idempotency behavior.
- Transactions protect multi-write database workflows.
- External side effects use durable outbox/retry patterns where appropriate.
- Migrations are reviewed and rehearsed against an isolated restored database.
- No production data was used as a test fixture or destructively cleaned.
- Rollout, verification, and recovery procedures are documented.

---

## 13. Instructions to the AI coding agent

Before changing files or the database:

1. Read this document, the approved CRM architecture/implementation plan, the supplied current-state database audit, and all repository instructions.
2. Re-inspect the actual repository and database target. Do not rely solely on the audit.
3. Produce a **schema-diff proposal**: existing model/field → target change → reason → data migration → compatibility plan.
4. Identify existing equivalent models/services before proposing new tables.
5. For each proposed table, explain why existing tables/configuration cannot satisfy the requirement.
6. Produce a migration sequence and exact affected files before implementation.
7. Identify all data backfills and write read-only validation queries first.
8. Stop for approval before destructive changes, table/column drops, data deletion, or irreversible transformations.
9. Implement one migration phase at a time; inspect generated SQL.
10. Run tests only against an isolated database.
11. Report changed schema, migration SQL, data impact, tests run, and unresolved risks after each phase.
12. Do not claim production safety without a successful rehearsal on a restored production copy.

**Priority order:** data preservation → tenant isolation → referential integrity → correctness of CRM domain model → reliable agent operations → maintainability → convenience.
"""

path = Path("/mnt/data/callmax_database_modernization_strategy.md")
path.write_text(content, encoding="utf-8")
print(f"Created: {path} ({path.stat().st_size} bytes)")
