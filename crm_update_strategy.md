## 1. Product and architecture goals

Build **one configurable multi-tenant CRM platform**, not a collection of separate CRMs for each industry.

The platform must provide:

- A shared Core CRM with reusable business entities and services.
- Industry-specific extensions that reuse Core entities instead of duplicating them.
- Business-level configuration and module activation.
- Versioned CRM templates that initialize new businesses.
- Separate application contexts for customers, CRM operations, and platform administration.
- Secure AI Phone Agent access to CRM functionality through backend tools and shared business logic.
- Strong tenant isolation at both application and database levels.
- Reliable operations that remain safe under retries, timeouts, and duplicate tool calls.

The implementation must first inspect the existing repository, database schema, migrations, routes, authentication, subscription system, agent runtime, and deployed environment. Do not assume that names or structures in this plan already exist exactly as written.

---

## 2. Core domain model

### 2.1 Shared Core CRM

Core entities and capabilities should be reusable across industries.

Initial Core scope:

- **Business** — tenant/business account.
- **BusinessMember** — users and their membership/role in a business.
- **Contact** — customer/contact record.
- **Staff** — employees or service providers. Reuse the existing Employee model/table where appropriate; do not create a duplicate merely to change terminology.
- **Service** — service offered by a business.
- **ServiceCategory** — classification of services.
- **Appointment** — booking/scheduled visit.
- **Activity Journal** — chronological record of meaningful business events and interactions.
- **Business Settings** — business-level configuration such as timezone, working hours, locale, and operational preferences.

Core modules initially exposed in the CRM Workspace:

- Overview
- Contacts
- Staff
- Services
- Appointments
- Activity Journal
- Settings

A module may contain multiple entities, APIs, services, UI pages, and permissions. A module is not a database table, and an entity is not a module.

### 2.2 Industry extensions

Industry extensions add domain-specific functionality while reusing Core entities.

#### Beauty Salon — initial extension

- **Staff Specializations** — qualifications or areas of expertise associated with staff.
- **Treatment History** — customer treatment/service history where additional beauty-specific information is required.

Use the shared Contact, Staff, Service, and Appointment entities wherever possible.

#### Auto Service — initial extension

- **Vehicles** — vehicles associated with a Contact/business.
- **Repair Orders / Work Orders** — actual repair work performed or planned.

Important distinction:

- Appointment = scheduled booking/visit.
- Repair Order = operational record of work being performed.

Do not treat an appointment as a repair order or force all appointments to have a vehicle.

#### Later roadmap — do not automatically include in the first migration

- Diagnostics
- Parts and inventory
- Packages
- Customer memberships
- Advanced stock management

Include these only when the existing product requires them and their scope is separately approved.

### 2.3 Specializations are not service categories

Keep these concepts independent:

- `ServiceCategory` classifies services.
- `Specialization` describes a staff member's qualification or expertise.
- `StaffSpecialization` links a staff member to a specialization.

Do not use `serviceCategoryId` as the specialization identifier and do not automatically map service categories to staff specializations. If a business later needs an explicit relationship between them, model that relationship separately and intentionally.

---

## 3. Tenant isolation and data integrity

Every business-owned record must be scoped to a `businessId`.

### Required application-level controls

- Authenticate the acting user or agent.
- Resolve the authorized business context on the server.
- Verify membership/agent assignment and required permissions.
- Scope every read, update, delete, and create operation to the authorized business.
- Never trust a `businessId` supplied by the browser or LLM as proof of access.
- Do not rely on hidden UI navigation as an authorization control.

### Required database-level controls

Where supported by the relational model, use composite uniqueness and composite foreign keys to prevent cross-tenant references.

Typical pattern:

- Parent table has a unique key on `(businessId, id)`.
- Child references the parent using `(businessId, parentId)`.
- A child row cannot reference a Contact, Staff member, Service, Appointment, Vehicle, or other business-owned record belonging to another tenant.

Apply this pattern to relevant relationships after inspecting the existing schema and Prisma capabilities. Do not add redundant constraints blindly; document relationships that cannot practically use a composite foreign key and enforce them in a centralized service layer.

### Ownership and membership

Avoid two competing sources of truth for business ownership.

- Inspect whether the existing system uses `Business.userId`, `BusinessMember`, or both.
- Define one canonical ownership/membership model.
- Migrate existing data without losing access.
- Keep business ownership and membership roles explicit.

### Data-model cautions

- Do not assume a phone number must be globally unique or unique per business without validating product requirements and existing data. Nullable/shared phone numbers and family/shared contacts must be considered.
- Preserve existing Employee fields and relationships during any Staff terminology or schema refactor.
- Backfill appointment/status values from actual existing records and valid domain rules, not guessed defaults.
- Correct indexes to match actual column names and query patterns (for example, do not index `status` if the schema uses `statusId`).
- Avoid adding Auto-specific foreign keys to generic Core entities unless the relationship is genuinely part of Core.
- Do not create compatibility views or rename physical tables unless repository and deployment analysis proves they are needed.

---

## 4. CRM Template System

Templates are reusable configuration blueprints, not separate CRM implementations, copied schemas, or shared mutable business data.

### 4.1 Template contents

A published template may define:

- Industry.
- Default enabled modules.
- Module configuration and defaults.
- Service categories.
- Specialization defaults, where appropriate.
- Appointment settings and allowed statuses.
- Working-hours defaults.
- Custom field definitions, if supported by the existing customization model.
- Workflow/automation presets.
- AI Agent capability presets.

Template defaults must be copied/applied as business-specific configuration or seed data. A business must not depend on mutable shared template rows for its live operational records.

### 4.2 Template lifecycle

Support a clear lifecycle:

- Draft
- Published
- Archived

Each published template must have a version and compatibility information.

Applying a template to a new business must record which template/version was applied. Changes to a global template must not silently overwrite a customer's customized business configuration.

Template updates should use explicit, reviewed migrations or opt-in upgrade operations. Preserve customer customizations and record what was changed.

### 4.3 Template persistence

Inspect existing tables and models before adding new ones. Ensure the database contract supports, directly or through equivalent existing structures:

- Template identity and industry.
- Template version and lifecycle status.
- Template module configuration.
- Template defaults/configuration payload.
- Business-to-applied-template/version relationship.
- Application history or audit information where needed.

Do not implement template routes/UI without corresponding durable persistence and lifecycle behavior.

### 4.4 New CRM creation flow

1. User opens **My Businesses**.
2. User selects **Create New CRM**.
3. User chooses an industry.
4. System offers published templates compatible with that industry.
5. User enters business details.
6. User reviews enabled modules and initial configuration.
7. Backend validates the request and creates the Business and owner membership.
8. Backend applies the selected template version and creates business-scoped defaults.
9. User is redirected to that business's CRM Workspace.

The operation should be transactional or safely resumable so a partially created business is not left in an inconsistent state.

---

## 5. Application contexts and navigation

Keep four distinct application contexts. They may live in one frontend deployment; they do not require separate deployments.

### 5.1 User Dashboard

Account-level overview, shortcuts, account settings, and access to the user's businesses. It is not the full operational CRM.

### 5.2 My Businesses

Customer-facing list of businesses the current user is authorized to access.

- List businesses and relevant access/role information.
- Provide `Create New CRM`.
- Allow the user to open a selected business Workspace.

This is not an admin-only page.

### 5.3 CRM Workspace

Operational CRM for one selected business.

- Has its own Workspace layout and navigation.
- Clearly identifies the active business.
- Provides a business switcher and a route back to My Businesses.
- Displays Core and industry modules according to industry compatibility, plan entitlement, business activation, and user permissions.
- Must never mix records between businesses when switching context.

Suggested route pattern (adapt to existing router conventions):

```text
/app/dashboard
/app/businesses
/app/businesses/new
/app/businesses/:businessId/crm/*
/admin/*
```

The URL's `businessId` is a selector, not proof of authorization.

### 5.4 Super Admin Panel

Restricted to platform administrators. Used for platform-level management, such as:

- Industries
- Module registry
- Global CRM templates
- Template publication/versioning
- Plans and entitlements
- Platform administration

Ordinary business owners must not receive Super Admin access merely because they own a business.

### 5.5 Dynamic module visibility

A module should be available only when all relevant conditions pass:

1. Module is compatible with the business industry.
2. Business plan/subscription allows it.
3. Module is enabled for that business.
4. Current user has permission to access it.

Hiding a navigation item is not authorization. Backend endpoints must enforce the same rules.

---

## 6. Module registry, plans, and permissions

Keep these concerns distinct:

- **Industry compatibility:** whether a module supports the business's industry.
- **Plan entitlement:** whether the subscription allows the module.
- **Business activation:** whether the business has enabled the module.
- **User authorization:** whether this user may access the module/action.
- **Agent authorization:** whether this AI agent may execute the action.

Inspect and reuse the existing subscription/billing implementation. Ensure there is a clear relationship between a Business and its applicable subscription/plan. Do not introduce a second competing plan system.

A central backend policy/service layer should evaluate module availability and permissions. Avoid duplicating inconsistent checks across route handlers.

---

## 7. AI Phone Agent architecture

AI Phone Agents are configured by users in the Dashboard and operate on behalf of a specific business.

A user may configure:

- Agent name.
- System Prompt.
- Industry association.
- Business assignment.
- Voice and language.
- Model/provider settings.
- Enabled capabilities/tools.
- Active/inactive status.

The agent receives phone calls, interacts with callers, and may perform CRM actions such as looking up services, checking availability, creating or changing appointments, and managing contact information.

### 7.1 Separate Agent Configuration from Agent Runtime Context

**Agent Configuration** is user-managed configuration:

- Name
- System Prompt
- Industry
- Business assignment
- Voice/language/model
- Enabled capabilities
- Status

**Agent Runtime Context** is established and validated by the backend for each call/tool execution:

- `agentId`
- `businessId`
- `callId`
- Effective permissions
- Active module/plan context
- Authenticated execution context

The runtime must derive trusted identity and business scope from the authenticated call/agent configuration. Do not trust LLM-supplied `agentId`, `businessId`, permissions, or role values.

### 7.2 Agent Authorization

Agent Authorization means controlling which CRM actions a specific AI agent can execute and on which business data.

It is separate from the authorization of a human Dashboard user.

Recommended authorization flow:

1. Identify the agent from trusted call/runtime context.
2. Confirm the agent exists, is active, and is assigned to the target business.
3. Resolve the business context server-side.
4. Check whether the requested tool/action is enabled for the agent.
5. Check business-level constraints: industry compatibility, plan entitlement, and module activation.
6. Validate the operation's business scope and referenced records.
7. Execute through shared CRM services.
8. Record the execution and its outcome.

Example permission names (illustrative; finalize after auditing actual tools):

```text
contacts.read
contacts.create
services.read
staff.read
appointments.read
appointments.create
appointments.reschedule
appointments.cancel
```

Do not automatically grant every permission to every agent. The business owner should be able to enable appropriate capabilities, subject to platform and plan rules.

The backend must enforce permissions for every tool call. System Prompt instructions are not a security boundary. If the LLM calls a tool with another business's `businessId` or record ID, the backend must reject the request.

### 7.3 Shared CRM business logic

AI tools and the human CRM UI must use the same underlying CRM services and domain rules.

For example, `createAppointment` invoked by an AI agent must use the same appointment creation logic as the CRM UI, including:

- Tenant ownership checks.
- Contact and service validation.
- Staff/service compatibility where applicable.
- Business timezone and working hours.
- Availability and scheduling conflict checks.
- Status and lifecycle rules.
- Activity Journal/audit events.
- Notification/outbox behavior where applicable.

Do not let AI tools write directly to database tables or implement a second version of CRM business logic.

### 7.4 Agent execution audit

Record relevant tool executions with enough information to investigate failures and security issues:

- Agent and business identifiers.
- Call identifier, where available.
- Tool/action name.
- Request/correlation identifier.
- Sanitized input or payload reference, subject to privacy policy.
- Execution status and timestamps.
- Result/error classification.
- Idempotency reference, where applicable.

Do not indiscriminately store sensitive caller data or secrets in logs. Define retention and redaction rules.

---

## 8. Idempotency and reliable tool execution

Idempotency prevents a retry of the same logical operation from creating duplicate side effects.

This is especially important for phone agents because tool calls may be retried after timeouts, lost responses, provider retries, or interrupted calls.

### 8.1 Operations requiring idempotency

Apply idempotency to side-effecting operations, including:

- Appointment creation.
- Appointment cancellation.
- Appointment rescheduling.
- Contact creation where duplicate creation is possible.
- Sending SMS/email/confirmation messages.
- Other external or irreversible actions.

Read-only operations such as listing services or checking availability usually do not need idempotency.

### 8.2 Idempotency key and scope

Each logical operation must have a stable unique key. The key should be generated or assigned by a trusted orchestration layer and remain the same across retries of that operation.

A key should be scoped to the relevant tenant and operation context, for example:

- `businessId`
- `agentId` or execution principal
- operation/action
- idempotency key

A `callId` can help establish context, but it is not sufficient by itself if multiple distinct operations can occur during one call. Do not generate a new key for every retry.

### 8.3 Required behavior

For a repeated request with the same key:

- **Completed:** return the previously stored outcome; do not repeat the side effect.
- **In progress:** do not start a parallel duplicate; return/await an in-progress outcome according to the API contract.
- **Failed:** follow an explicit retry policy. Distinguish a safe retryable failure from a completed side effect whose response was lost.
- **Different payload with same key:** reject as an idempotency conflict.

Store a stable request fingerprint/hash so the backend can detect reuse of the same key with different input.

### 8.4 Persistence and transactions

Keep the execution audit and idempotency record conceptually separate:

- `agent_tool_executions` records what happened for observability/audit.
- `agent_idempotency_keys` (or an equivalent general idempotency store) prevents duplicate logical operations and stores/references the stable result.

For database-local operations, commit the business mutation and the completed idempotency result atomically in one database transaction. Enforce a unique constraint on the idempotency scope/key.

Do not create a uniqueness rule that contradicts the intended audit behavior. Repeated attempts may each have execution-log rows while sharing one idempotency record/result.

For external side effects such as SMS/email, a PostgreSQL transaction cannot guarantee exactly-once delivery to an external provider. Use an Outbox Pattern, durable delivery state, retries, and provider-side idempotency support where available. Be explicit that exactly-once delivery cannot be guaranteed if the external provider does not support idempotent requests or reliable deduplication.

---

## 9. Activity Journal and auditability

Activity Journal should be a chronological, persistent history of meaningful business events, not merely a free-text notes field.

Examples:

- Contact created or updated.
- Appointment created, rescheduled, cancelled, completed, or marked as no-show.
- Repair Order opened or updated.
- Important staff/business changes.
- AI agent actions that affect business records.

Where relevant, record actor type and identifier (user, agent, system), business scope, event type, timestamp, and references to affected records.

Separate business-facing activity history from security/technical logs where their retention, visibility, and privacy requirements differ.

---

## 10. Database and migration strategy

The existing development and production environments may point to the same PostgreSQL database. Treat this as a high-risk constraint until verified otherwise.

### Mandatory safeguards

1. Inspect actual environment variables and database targets without exposing secrets.
2. Confirm whether development, tests, staging, and production use separate databases.
3. Create and verify a restorable production backup before schema changes.
4. Test migrations against an isolated database or a restored copy of production.
5. Review generated SQL and data backfills manually.
6. Use additive, backward-compatible migrations where possible.
7. Deploy schema changes before code that depends on them.
8. Keep old and new application versions compatible during rollout where required.
9. Verify row counts, relationships, constraints, and critical workflows after deployment.
10. Prepare a documented recovery/rollback strategy. Do not assume a down migration can safely reverse data transformations.

Never run destructive test cleanup against a shared production database. Tests must use an isolated test database with explicit safeguards.

Do not run `prisma migrate dev` against a shared production database. Use the repository's approved migration workflow, review migration SQL, and apply production migrations through the deployment process (for example, `prisma migrate deploy` where appropriate).

---

## 11. Implementation phases

The AI coding agent must work in small, reviewable phases. At the start of each phase, inspect the existing code and report the actual files, models, routes, and dependencies that will be changed.

### Phase 0 — Repository and environment audit

- Inspect the repository structure and current architecture.
- Inspect Prisma schema and all migrations.
- Inspect deployed database configuration and confirm environment separation.
- Inspect existing Business, BusinessMember, Contact, Employee/Staff, Service, Vehicle, Appointment, Agent, subscription, and permission models.
- Inspect authentication, tenant checks, agent call lifecycle, tool dispatcher, and frontend routes/layouts.
- Record current behavior and backward-compatibility constraints.
- Identify existing implementations that should be reused.

**Deliverable:** verified current-state map, risk list, migration plan, and a list of decisions requiring approval. No destructive changes.

### Phase 1 — Safety and test baseline

- Establish an isolated test database.
- Add or repair tests for tenant isolation and existing critical CRM workflows.
- Capture baseline behavior and data counts.
- Verify backup/restore procedure.
- Ensure tests cannot accidentally connect to production.

**Exit criteria:** safe test/migration environment and passing baseline tests.

### Phase 2 — Core domain and data integrity

- Align Core entities and relationships with the approved domain model.
- Separate ServiceCategory from Specialization/StaffSpecialization.
- Preserve Employee data and compatibility if it is reused as Staff.
- Keep Appointment distinct from Repair Order.
- Add tenant-scoped uniqueness and composite relationships where appropriate.
- Correct indexes and constraints based on actual schema/query patterns.
- Implement safe backfills based on verified source data.

**Exit criteria:** schema supports Core and initial industry relationships without cross-tenant references; existing data is preserved and verified.

### Phase 3 — CRM Template persistence and lifecycle

- Implement or adapt template persistence.
- Support draft/published/archived lifecycle and versioning.
- Store industry compatibility and module/configuration defaults.
- Record the template version applied to each business.
- Implement safe application of template defaults to a business.
- Ensure later template changes do not silently overwrite business customizations.
- Add tests for publishing, applying, versioning, and preserving customizations.

**Exit criteria:** template system is durable and functional end-to-end, not just UI/routes.

### Phase 4 — Module registry, plans, and authorization foundation

- Implement or consolidate the module registry.
- Define industry compatibility, plan entitlement, business activation, and user permission as separate checks.
- Reuse the existing subscription system or add a clear Business-to-subscription relationship if missing.
- Centralize backend policy evaluation.
- Ensure every protected API enforces authorization, regardless of frontend navigation.

**Exit criteria:** module access is consistent across UI and backend and cannot be bypassed by direct API calls.

### Phase 5 — Initial industry extensions

Implement only the approved initial scope:

- Beauty: Staff Specializations and Treatment History.
- Auto Service: Vehicles and Repair Orders/Work Orders.

Reuse Core Contact, Staff, Service, and Appointment entities. Defer Diagnostics, Parts/Inventory, Packages, and Memberships unless separately approved.

**Exit criteria:** industry modules work without duplicating Core entities or weakening tenant isolation.

### Phase 6 — Application context and CRM Workspace

- Separate User Dashboard, My Businesses, CRM Workspace, and Super Admin Panel.
- Add business selection/switching and the Create New CRM flow.
- Add industry/template selection and business initialization.
- Render module navigation dynamically using compatibility, plan, activation, and user permissions.
- Preserve or redirect existing CRM routes safely.
- Verify that switching businesses cannot leak or display stale data from the previous business.

**Exit criteria:** users can create, access, and switch between authorized business Workspaces without cross-tenant data exposure.

### Phase 7 — AI Phone Agent authorization and tool layer

- Audit and preserve the existing Agent configuration and phone-call lifecycle.
- Establish trusted Agent Runtime Context from server-side call/agent assignment.
- Separate human user authorization from AI agent authorization.
- Define agent permissions/capabilities.
- Enforce agent status, business assignment, module/plan constraints, and tenant-scoped record access on every tool call.
- Route AI tools through shared CRM services; prohibit direct table writes from tool handlers.
- Add execution audit, correlation IDs, error handling, and privacy-aware logging.
- Add tests for unauthorized tools, inactive agents, wrong business IDs, cross-tenant record IDs, and disabled modules.

**Exit criteria:** an agent can perform only explicitly allowed actions for its assigned business, even if the LLM supplies malicious or incorrect arguments.

### Phase 8 — Idempotency and external side effects

- Define a stable idempotency contract for every side-effecting tool.
- Implement durable idempotency records with scoped unique keys and request fingerprints.
- Separate idempotency records from tool execution audit rows.
- Persist database mutations and their idempotency outcomes atomically.
- Handle completed, in-progress, failed, and conflicting-payload retries.
- Use an Outbox Pattern for external notifications and other asynchronous side effects.
- Use provider-side idempotency where supported.
- Test duplicate calls, concurrent calls, timeout-after-commit, retry-after-failure, and same-key/different-payload cases.

**Exit criteria:** retries do not create duplicate database mutations or unintended repeated external actions within the guarantees supported by the provider.

### Phase 9 — Activity Journal, observability, and final verification

- Complete business Activity Journal events for key workflows.
- Verify agent execution audit and privacy/redaction behavior.
- Add integration and regression tests across Core, industry modules, templates, Workspace, and agents.
- Verify migrations on a restored production copy.
- Verify role/tenant/module/plan enforcement on backend routes.
- Run type checks, lint, unit tests, integration tests, and production build.
- Document deployment, recovery, and operational procedures.

**Exit criteria:** all acceptance criteria below pass and deployment is safe.

---

## 12. Required test scenarios

### Tenant isolation

- User from Business A cannot read or modify Business B records.
- Agent assigned to Business A cannot access Business B, even if the tool payload contains Business B's ID.
- A record in Business A cannot reference a Contact/Staff/Service/Vehicle from Business B.
- Business switching clears or reloads all business-scoped client state.

### Agent authorization

- Inactive agent cannot execute tools.
- Agent cannot execute a tool not granted to it.
- Agent cannot use a module disabled for the business.
- Agent cannot exceed plan entitlements.
- Agent cannot access records outside its assigned business.
- System Prompt or LLM arguments cannot override backend permissions.
- Human user permissions and agent permissions are evaluated independently.

### Idempotency

- Same key and same payload after success returns the original result without repeating the mutation.
- Concurrent requests with the same key do not create duplicate records.
- Same key with a different payload returns a conflict.
- A timeout after a successful database commit followed by retry returns the committed result.
- Failed operations follow the documented retry policy.
- Multiple attempts can be audited without creating multiple logical side effects.
- External notifications use durable delivery/retry state and provider deduplication where supported.

### Templates

- Only published compatible templates can be selected by customers.
- Applying a template creates business-scoped defaults.
- Applied template version is recorded.
- Publishing a new template version does not silently overwrite existing businesses.
- Business customizations survive template publication and unrelated upgrades.

### CRM workflows

- Contact, Staff, Service, Appointment, Vehicle, and Repair Order relationships are valid and tenant-scoped.
- Appointment scheduling checks business timezone, working hours, availability, and conflicts.
- Appointment and Repair Order lifecycle remain distinct.
- Activity Journal records relevant business events.

### Deployment and migration

- Tests use an isolated database.
- Migration SQL is reviewed.
- Backup restoration is verified.
- Migrations succeed on a restored production copy.
- Critical data counts and relationships are checked before and after deployment.

---

## 13. Definition of Done

The modernization is complete only when:

- The CRM is a shared configurable multi-tenant platform.
- Core entities are reused across industries.
- Initial industry extensions do not duplicate Core concepts.
- Tenant isolation is enforced in backend logic and database relationships where practical.
- CRM Templates have persistence, lifecycle, versioning, and safe application behavior.
- Dashboard, My Businesses, CRM Workspace, and Super Admin are distinct contexts.
- Module compatibility, plan entitlement, business activation, user permissions, and agent permissions are separate and consistently enforced.
- AI agents use trusted server-side runtime context and shared CRM services.
- Every agent tool call is authorized by the backend.
- Side-effecting agent operations have reliable idempotency behavior.
- Tool execution audit and business Activity Journal are appropriately recorded.
- Tests cannot mutate production data.
- Existing customer data and critical workflows remain intact.
- Migrations, deployment, and recovery procedures are documented and verified.

---

## 14. Instructions for the AI coding agent

Before implementation:

1. Read the existing architecture/specification documents and inspect the actual repository.
2. Treat this plan as the target direction, but do not assume the current schema matches the examples.
3. Produce a file-by-file implementation plan based on the real codebase.
4. Identify existing models/services/routes that can be reused.
5. Identify schema conflicts, data migration risks, and unresolved product decisions.
6. Do not create duplicate entities or a parallel subscription/permission system.
7. Do not execute migrations or destructive operations until the database target, backup, isolated test environment, and migration SQL have been reviewed.
8. Implement one phase at a time, with tests and a concise report of changed files, migration impact, and remaining risks.
9. Stop and request approval before any destructive or irreversible database operation.
10. Do not claim a phase is complete unless its exit criteria and tests have actually passed.

**Implementation priority:** correctness, tenant isolation, data preservation, and production reliability take precedence over broad feature coverage or rapid UI completion.
"""









