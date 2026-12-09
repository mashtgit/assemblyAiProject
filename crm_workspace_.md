# CRM Workspace Architecture & Implementation Guide

**Purpose:** Specify how the CRM must be organized as a distinct workspace in the SaaS application, separate from the general user Dashboard.

**Audience:** AI coding agents, developers, and technical reviewers.

**Related specification:** This document complements `CORE_CRM_ARCHITECTURE.md`. The main document defines CRM domain modules, entities, industry extensions, tenant isolation, module entitlements, and AI Phone Agent integration. This document defines application areas, navigation, routes, user journeys, and implementation steps.

**Important:** This is a target specification, not a description of what already exists. Inspect the repository and database before changing anything.

---

## 1. Core Product Decision

The CRM must **not be implemented as a collection of operational pages inside the general Dashboard**.

Separate the product into four application areas:

1. **User Dashboard** — account-level overview and entry point.
2. **My Businesses** — customer-facing list of businesses/CRM workspaces the signed-in user can access.
3. **CRM Workspace** — operational CRM interface for one selected business.
4. **Super Admin Panel** — internal platform administration, including global CRM template management.

These areas may share one frontend application, design system, authentication system, backend, and database. They are distinct navigation and authorization contexts; they do not require separate deployments by default.

### 1.1 Conceptual structure

```text
SAAS PLATFORM
|
+-- USER APPLICATION
|   +-- Dashboard
|   |   +-- Account-level overview
|   |   +-- Summary of accessible businesses
|   |   +-- Notifications and shortcuts
|   |   +-- AI Phone Agent overview/shortcut, if applicable
|   |
|   +-- My Businesses
|   |   +-- List businesses accessible to current user
|   |   +-- Create New CRM
|   |   +-- Open a business CRM
|   |   +-- Business membership/access information
|   |
|   +-- CRM Workspace (one selected business at a time)
|       +-- Overview
|       +-- Contacts
|       +-- Staff
|       +-- Services
|       +-- Appointments
|       +-- Activity Journal
|       +-- Enabled industry modules
|       +-- Business Settings
|
+-- SUPER ADMIN PANEL (platform staff only)
    +-- Admin Dashboard
    +-- All Businesses
    +-- CRM Templates
    +-- Industries
    +-- Module Registry
    +-- Users / Platform Access
    +-- Subscription Plans / Entitlements
    +-- Platform Settings
```

The exact labels can follow existing product conventions, but the separation of responsibilities must remain.

## 2. Responsibilities of Each Area

| Area | Purpose | Typical user |
|---|---|---|
| User Dashboard | Account-level information and shortcuts | Signed-in SaaS customer |
| My Businesses | Select, create, and manage accessible business workspaces | Business owner or authorized member |
| CRM Workspace | Day-to-day operations for one business | Owner, manager, receptionist, employee |
| Super Admin Panel | Configure and operate the SaaS platform | Authorized platform administrator |

### 2.1 User Dashboard

The Dashboard is **not the CRM itself**. It is an account-level landing page.

It may show:
- A summary of the user's businesses.
- High-level statistics across businesses, only where the user is authorized to see them.
- Recent notifications.
- AI Phone Agent account-level status or shortcuts, if consistent with the existing product.
- A shortcut to open a recent/default business workspace.
- A clear link to **My Businesses**.

Do not place full operational Contacts, Appointments, Staff, Services, Vehicles, Repair Orders, or other CRM interfaces inside the general Dashboard.

If the application already has an AI Phone Agents area, inspect its current purpose and preserve existing behavior. Do not redesign or relocate it as part of this task unless the approved plan requires it.

### 2.2 My Businesses

`My Businesses` is a **customer-facing page**, not a Super Admin page.

It lists only businesses that the authenticated user is authorized to access.

Each business entry may show:
- Business name.
- Industry.
- Logo/avatar, if supported.
- Status.
- Current user's role.
- Enabled modules or plan summary, where useful.
- Action to open the CRM Workspace.

Primary action: **Create New CRM**.

Other actions may include editing the business profile, managing members, managing the subscription, or archiving a business, subject to permissions and safe workflows.

Do not expose platform-wide business records to ordinary users.

### 2.3 CRM Workspace

The CRM Workspace is the operational environment of one selected business.

It must be business-scoped. All page data, API requests, queries, mutations, and related records must be scoped to that business and authorized on the backend.

The Workspace should have its own layout/navigation context:
- CRM sidebar or workspace navigation.
- Header showing the active business name.
- Business switcher or clear route back to My Businesses.
- User/profile controls.
- Notifications and contextual actions, where applicable.

The Workspace must be a distinct application context, not merely another subsection of the account Dashboard.

### 2.4 Super Admin Panel

The Super Admin Panel is for internal platform administration.

It may include:
- CRM Template Management.
- Industry Management.
- Module Registry.
- Platform-wide business administration.
- Platform user/access administration.
- Subscription plans and entitlements.
- Platform configuration and audit tools.

Only authorized platform staff may access it. Owning a business must not automatically grant Super Admin permissions.

## 3. Recommended Navigation and Routes

Follow existing routing conventions if they are sound. The paths below are illustrative, not mandatory.

```text
/app
  /dashboard
  /businesses
  /businesses/new

  /businesses/:businessId
    /crm
    /crm/contacts
    /crm/staff
    /crm/services
    /crm/appointments
    /crm/journal
    /crm/vehicles             (only when enabled/compatible)
    /crm/repair-orders        (only when enabled/compatible)
    /crm/treatment-history   (only when enabled/compatible)
    /settings

/admin
  /dashboard
  /businesses
  /crm-templates
  /industries
  /modules
  /users
  /subscription-plans
  /settings
```

Route rules:
1. A business CRM route must identify the target business, explicitly in the route or through an established secure workspace context.
2. The backend must verify that the current user is a member of that business and has the required permission.
3. A `businessId` in a URL is not proof of access.
4. A user without access must receive a safe `403` or `404` response according to the application's security policy.
5. A business-specific page must never silently fall back to another business's data.
6. Direct navigation, refresh, and deep links must preserve the correct authorized workspace context.
7. Super Admin routes require a separate platform-level authorization check.

Avoid duplicate pages for each industry. Use one shared Workspace shell and render compatible modules according to business configuration and user access.

## 4. User Journey: Create a New CRM

The flow starts at **My Businesses → Create New CRM**. It is customer onboarding, not platform administration.

### Step 1 — Choose Industry

Show industries currently available to customers, such as Beauty Salon and Auto Service. Show other industries only when they are genuinely supported and published. Do not show draft or unavailable templates to ordinary users.

### Step 2 — Choose CRM Template

Show published templates compatible with the selected industry and available under the user's plan or purchase options.

A template is a reusable configuration blueprint, not a separate copy of CRM code or database schema.

A template may define defaults for:
- Compatible industry.
- Default module selection.
- Service categories.
- Staff specializations.
- Appointment statuses and scheduling settings.
- Business custom fields, if supported.
- Workflow presets.
- AI Phone Agent capability presets, if supported.

Validate compatibility and module entitlements on the backend.

### Step 3 — Enter Business Information

Collect only information required to create the business and initialize its Workspace. Depending on the existing product, this may include business name, industry, contact details, address/service location, timezone, currency, and locale.

Do not ask for optional configuration that can safely be completed later unless it is essential for creation.

### Step 4 — Review Configuration

Show the selected template, modules that will be enabled, unavailable modules (if relevant), and important defaults. Allow changes only where the product supports them. Backend validation remains authoritative.

### Step 5 — Create Workspace

On confirmation, the backend must:
1. Authenticate the user.
2. Validate business creation limits and plan rules.
3. Validate industry and template status/compatibility.
4. Create the business/tenant.
5. Create the owner's business membership and initial role.
6. Apply template configuration to this business.
7. Enable only compatible and entitled modules.
8. Create or seed required business-scoped defaults.
9. Record the selected template and version.
10. Return the new business ID and authorized Workspace destination.

Use a transaction or a reliable staged workflow with rollback/compensation where required. Avoid leaving partially initialized businesses if a step fails.

### Step 6 — Open CRM Workspace

After successful creation, redirect the user to the new business's CRM Workspace, normally its Overview page. The user must be able to return to My Businesses and reopen it later.

## 5. Business Switching and Multiple Workspaces

One SaaS user may access multiple businesses. The active business must always be clear.

Recommended behavior:
- My Businesses lists all businesses the user can access.
- Each business opens its own Workspace context.
- The Workspace header identifies the active business.
- A business switcher may let the user switch without returning to the account Dashboard.
- Switching replaces the active business context and reloads all business-scoped data.
- If access is revoked, the user's routes and API operations must stop working after authorization state is refreshed.

Never mix records from different businesses in one CRM list, calendar, or detail page unless an explicitly designed and authorized cross-business report exists.

If the product later supports branches/locations under one business, model that relationship deliberately. Do not assume every separate business is a branch or every branch is a separate tenant. Inspect the existing domain model first.

## 6. CRM Workspace Navigation and Dynamic Modules

Use one shared Workspace navigation framework.

### 6.1 Shared Core navigation

The initial Core navigation may include:
- Overview.
- Contacts.
- Staff.
- Services.
- Appointments.
- Activity Journal.

Use the canonical names and responsibilities from `CORE_CRM_ARCHITECTURE.md`.

### 6.2 Industry-specific navigation

Show industry modules only when all applicable conditions are met:
1. Compatible with the business industry.
2. Available under the business's subscription entitlements.
3. Enabled for that business.
4. Accessible to the current user.

Examples:

**Beauty Salon**
- Treatment History.
- Other supported beauty-specific modules.

**Auto Service**
- Vehicles.
- Repair Orders.
- Diagnostics.
- Other supported automotive modules.

Do not hardcode separate application layouts for each industry. Prefer a shared Workspace shell and a module registry/configuration mechanism consistent with the existing codebase.

### 6.3 Visibility is not authorization

Hiding a navigation item is only a UI behavior. Every backend endpoint, service method, query, and mutation must independently enforce authentication, business membership, role/permission, plan entitlement, module compatibility/activation, and resource-level access rules.

## 7. CRM Templates: Customer Side vs. Admin Side

Keep template creation and template consumption separate.

**Customer-facing behavior**
- User chooses from published templates during CRM creation.
- User may view template descriptions and included modules.
- User may customize their own business configuration within permitted limits.
- Ordinary users cannot edit global system templates.

**Super Admin behavior**
- Authorized platform staff create and edit system templates.
- Admins configure industry compatibility and default modules/settings.
- Admins validate and publish templates.
- Admins manage template versions and availability.

**Template application rules**
- Applying a template creates business-specific configuration and seed data.
- Do not share mutable business records between customers.
- Changes to a global template must not silently overwrite customer customizations.
- Future template updates/migrations for existing businesses must be explicit, versioned, reviewable, and safe.
- A business should retain the template and version used to initialize it.

Template persistence belongs to the main architecture and existing data model. Do not create duplicate template tables if equivalent structures already exist.

## 8. Authorization and Tenant Isolation

For every business-scoped request:
1. Identify the authenticated user/service identity.
2. Resolve the requested business.
3. Verify the user's membership/access.
4. Verify the required role/permission.
5. Verify subscription and module entitlement where applicable.
6. Verify referenced records belong to the same business.
7. Execute only after all checks pass.

Security requirements:
- Never trust a client-provided business ID without backend validation.
- Never rely on frontend route guards as the only security control.
- Never allow cross-business foreign-key references.
- Apply tenant filters to reads as well as writes.
- Protect exports, background jobs, webhooks, scheduled tasks, and AI agent tools with the same tenant rules.
- Do not expose platform-wide admin endpoints to business users.
- Log sensitive administrative actions appropriately without logging secrets.

If the project uses database row-level security, verify that policies cover all relevant tables and operations. If tenant isolation is implemented in backend services, verify every access path consistently uses the authorized business context.

## 9. Relationship to AI Phone Agents

The CRM Workspace and AI Phone Agent management may be separate product areas depending on the existing product design. Do not assume the AI Phone Agents Dashboard is the CRM Workspace.

The architecture should support:
- Assigning an AI agent to a specific business.
- Restricting the agent to that business's CRM data.
- Exposing only tools supported by the business's industry and enabled modules.
- Enforcing backend permissions for every agent tool call.
- Recording agent actions in the appropriate logs and, where applicable, the CRM Activity Journal.

Examples:
- A Beauty Salon agent may check availability and create an appointment.
- An Auto Service agent may retrieve a customer's vehicle and create an appointment. Creating a Repair Order requires its own authorized workflow.

The LLM prompt is not an authorization boundary. Reuse the shared CRM service/API layer defined in the main architecture.

## 10. UI and UX Requirements

### 10.1 Clear application context

Users must be able to tell whether they are in the account Dashboard, My Businesses, a specific CRM Workspace, or the Super Admin Panel. Use distinct titles, navigation, breadcrumbs, or workspace headers.

### 10.2 Workspace header

At minimum, identify the active business and provide a business switcher or route back to My Businesses, plus account/profile controls. Do not expose sensitive business information.

### 10.3 Empty states

Provide useful empty states:
- No businesses → explain how to create the first CRM and show `Create New CRM`.
- No contacts/appointments/services → explain the next relevant action.
- Industry module unavailable/disabled → explain its availability without exposing unauthorized controls.
- No access → show a safe error and a route back to an authorized area.

### 10.4 Responsive behavior and accessibility

Support desktop, tablet, and mobile layouts. Navigation may collapse on small screens, but active business context and security behavior must remain unchanged. Follow existing design-system conventions. Controls need labels, keyboard accessibility, loading/error states, and confirmation for destructive actions.

## 11. Implementation Guidance for the AI Coding Agent

**Do not start by rewriting the Dashboard or creating a new frontend application.** Inspect the current project and determine the smallest safe change.

### Phase 1 — Inspect

Inspect and report:
- Frontend framework and routing architecture.
- Existing Dashboard routes, layouts, navigation, and components.
- Existing CRM pages and where they currently live.
- Business/tenant entity and membership model.
- User roles and permissions.
- Industry and module configuration.
- AI Phone Agent pages and assignment model.
- Existing CRM templates, if any.
- Backend APIs, database policies, and tenant-scoping patterns.
- Tests and UI conventions.

Reference actual file paths, route definitions, components, services, tables, and policies.

### Phase 2 — Gap analysis

Identify:
- Which pages belong to Dashboard, My Businesses, CRM Workspace, or Super Admin.
- Which CRM pages are embedded in Dashboard and need re-routing.
- Which components/layouts can be reused.
- Whether membership and business switching already exist.
- Whether template selection/application already exists.
- Duplicated navigation, business context, or authorization logic.
- Risks to existing URLs, bookmarks, integrations, and workflows.

Do not assume a feature is missing merely because its name differs from this document.

### Phase 3 — Plan before editing

Provide:
1. Current-state summary.
2. Target route and layout structure.
3. Pages/components to reuse, move, create, or deprecate.
4. Backend/API changes.
5. Database changes, only if required.
6. Authorization and tenant-isolation changes.
7. Migration and backward-compatibility strategy.
8. Ordered implementation stages.
9. Tests and acceptance criteria.

Wait for approval before broad implementation if the workflow requires approval.

### Phase 4 — Implement incrementally

Implement only the stages that the gap analysis confirms are necessary.

**Stage A — Application separation**
- Establish/refactor route and layout boundaries for Dashboard, My Businesses, CRM Workspace, and Super Admin.
- Preserve existing functionality.
- Avoid unrelated redesign.

**Stage B — My Businesses**
- List businesses accessible through the authenticated user's memberships.
- Add the Create New CRM entry point.
- Add open-workspace actions.
- Enforce access on the backend.

**Stage C — CRM Workspace**
- Create/adapt one shared Workspace shell.
- Add active business context and switching.
- Move/re-route existing CRM modules without duplicating domain logic.
- Preserve existing data and identifiers.

**Stage D — Dynamic module navigation**
- Render Core and industry modules based on business configuration, entitlement, activation, and permissions.
- Enforce the same rules in the backend.

**Stage E — CRM creation flow**
- Implement industry and published-template selection if absent.
- Create business and membership safely.
- Apply template configuration and permitted modules.
- Redirect to the created Workspace.

**Stage F — Super Admin separation**
- Keep global template, industry, module, and platform management in protected admin routes.
- Ensure ordinary business users cannot access these operations.

Do not rebuild features that already work.

### Phase 5 — Verify

Run and report actual results for:
- Route and deep-link navigation.
- Dashboard regression behavior.
- My Businesses membership filtering.
- Creating a business and opening its Workspace.
- Switching between two businesses without data leakage.
- Direct URL access to another user's business.
- Role and permission enforcement.
- Module compatibility, plan entitlement, and activation.
- Template availability/application, if implemented.
- Super Admin route protection.
- Existing Beauty Salon and Auto Service workflows.
- AI Phone Agent business scoping, if affected.
- Database migrations, type checks, linting, and relevant tests.

Do not claim a test passed unless it was actually executed.

## 12. Acceptance Criteria

### Application structure
- [ ] General Dashboard is account-level, not the container for the full CRM.
- [ ] My Businesses is customer-facing.
- [ ] CRM Workspace is a distinct business-scoped context.
- [ ] Super Admin is a separate protected platform-administration area.
- [ ] Separation does not require unnecessary separate deployments or duplicated applications.

### Business access
- [ ] Users see only businesses they are authorized to access.
- [ ] Users can open an authorized Workspace.
- [ ] Active business is clearly identified.
- [ ] Switching loads the correct business context.
- [ ] Deep links and refresh preserve secure access.

### CRM modules
- [ ] Core modules are shared, not duplicated by industry.
- [ ] Industry modules appear only when compatible and available.
- [ ] Backend authorization matches UI module visibility.
- [ ] Existing CRM data and workflows are preserved.

### Creation and templates
- [ ] Create New CRM starts from My Businesses.
- [ ] Users can select only published, compatible templates available to them.
- [ ] Business creation and initial configuration are safely applied.
- [ ] Template defaults become business-specific configuration.
- [ ] Template changes do not silently overwrite existing business customizations.

### Security and quality
- [ ] Business-scoped reads and writes enforce tenant isolation.
- [ ] Client-supplied business IDs are validated server-side.
- [ ] Ordinary users cannot access Super Admin operations.
- [ ] AI agent operations remain business-scoped and permission-checked.
- [ ] Existing functionality remains operational.
- [ ] Relevant automated checks are executed and results documented.

## 13. Non-Negotiable Principles

1. **Dashboard is not the CRM.** It is the account-level overview and entry point.
2. **My Businesses belongs to the customer application.** It is not the Super Admin business directory.
3. **CRM Workspace is business-scoped.** One shared Workspace implementation serves multiple industries.
4. **Super Admin is platform-level.** Global templates, industries, modules, and platform settings belong there.
5. **One CRM codebase.** Do not build separate CRM applications for each industry.
6. **Business context is security-sensitive.** Validate it on every backend operation.
7. **Navigation is not authorization.** Hiding a menu item does not secure an endpoint.
8. **Templates configure; they do not clone the application.**
9. **Preserve existing functionality and data.** Refactor incrementally.
10. **Analyze before implementation.** The actual repository and database determine what needs to change.

## 14. Suggested Prompt for the AI Coding Agent

Place this document in the repository, for example at `docs/CRM_WORKSPACE_IMPLEMENTATION.md`, then use:

```text
Read and follow these documents:
- /docs/CORE_CRM_ARCHITECTURE.md
- /docs/CRM_WORKSPACE_IMPLEMENTATION.md

The first document defines the CRM domain and SaaS architecture.
The second defines how CRM is separated from the general Dashboard
and organized into My Businesses, CRM Workspace, and protected
Super Admin areas.

First inspect the existing repository, database, routes, layouts,
authorization, and current CRM/AI Phone Agent functionality.

Do not modify code yet.

Produce an Architecture Gap Analysis that:
1. Describes the current application structure with actual file paths.
2. Maps existing pages to Dashboard, My Businesses, CRM Workspace,
   and Super Admin.
3. Identifies CRM pages currently inside Dashboard and how to
   separate them safely.
4. Identifies reusable layouts, components, APIs, and data models.
5. Checks business membership, tenant isolation, roles, and permissions.
6. Checks existing industry/module/template behavior.
7. Lists required frontend, backend, database, and routing changes.
8. Identifies backward-compatibility and data-loss risks.
9. Proposes a staged implementation plan with tests and acceptance
   criteria.

Do not invent existing tables, routes, APIs, or files.
Do not duplicate existing functionality.
Do not perform destructive migrations.
Wait for approval before implementation.
```

**Final instruction:** Treat `CORE_CRM_ARCHITECTURE.md` and this document as complementary target specifications. Treat the current codebase and database as the source of truth for existing implementation details. Identify gaps first, propose a safe plan, and implement only approved changes.
