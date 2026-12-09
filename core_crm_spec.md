# Core CRM SaaS Architecture & Implementation Specification

**Document purpose:** Define the product architecture, domain model,
module boundaries, SaaS principles, and implementation rules for a
multi-tenant CRM platform serving multiple business industries.

**Intended audience:** AI coding agents, developers, and technical
reviewers.

**Implementation status:** This document describes the target
architecture. It does not assume that every listed module, entity,
field, endpoint, or workflow already exists in the codebase.

------------------------------------------------------------------------

## 1. Product Vision

Build **one configurable, multi-tenant CRM platform** with:

1.  A reusable **Core CRM** shared by all supported industries.
2.  Optional **industry-specific modules** that extend the Core.
3.  A shared **AI Phone Agent integration layer** that exposes permitted
    CRM capabilities to agents.
4.  Centralized module, subscription, and permission management.

Do not build a separate CRM implementation for each industry. Reuse
common functionality and add industry-specific behavior through
extensions.

Initial supported industries:

-   Beauty Salon
-   Auto Service

The architecture should allow additional industries to be added without
rewriting the Core.

## 2. Terminology: Keep These Concepts Separate

  -----------------------------------------------------------------------
  Concept                 Meaning                 Examples
  ----------------------- ----------------------- -----------------------
  Platform                The complete SaaS       CRM Platform
                          product                 

  Tenant / Business       A customer business     A salon, an auto repair
                          using the platform      shop

  Industry                The business category   `beauty_salon`,
                          that determines         `auto_service`
                          compatible industry     
                          functionality           

  Module                  A functional area of    Contacts, Appointments,
                          the application,        Vehicles
                          including its UI,       
                          logic, and possibly     
                          multiple entities       

  Entity                  A business object       Contact, Appointment,
                          represented in the      Vehicle
                          domain model            

  Attribute / Field       A property of an entity `name`, `phone`, `vin`

  Relationship            A defined association   Contact has many
                          between entities        Vehicles

  Database table          A persistence structure `contacts`,
                          used to store data      `appointments`

  API                     An interface for        CRM API
                          accessing application   
                          functionality           

  Permission              An authorization rule   `appointments.create`
                          allowing or denying an  
                          action                  

  Subscription plan       A commercial plan that  Starter, Pro
                          determines plan-level   
                          entitlements            
  -----------------------------------------------------------------------

**Important distinctions:**

-   A Module is not an Entity.
-   An Entity is not necessarily identical to one database table;
    inspect the existing data model before deciding its physical
    representation.
-   A Module can use multiple entities.
-   One shared entity can be used by multiple modules.
-   Do not create duplicate entities or tables for the same business
    concept merely because different industries use it.

## 3. Target Architecture

``` text
CRM PLATFORM
|
+-- SaaS FOUNDATION
|   +-- Tenant / Business Management
|   +-- Authentication & Authorization
|   +-- Subscription & Entitlements
|   +-- Module Registry & Activation
|   +-- Audit & Security
|
+-- CORE CRM (shared across industries)
|   +-- Overview
|   +-- Contacts
|   +-- Staff
|   +-- Services
|   +-- Appointments
|   +-- Activity Journal
|
+-- INDUSTRY EXTENSIONS
|   +-- BEAUTY SALON
|   |   +-- Beauty-specific service configuration
|   |   +-- Treatment History
|   |   +-- Packages & Memberships (optional/future)
|   |
|   +-- AUTO SERVICE
|       +-- Vehicles
|       +-- Repair Orders
|       +-- Diagnostics
|       +-- Parts & Inventory (optional/future)
|       +-- Vehicle Service History
|
+-- AI PHONE AGENT INTEGRATION
    +-- Shared CRM API / service layer
    +-- Agent assignments
    +-- Tool capabilities
    +-- Permissions and authorization
    +-- Industry-specific workflows
    +-- Call and tool-execution logs
```

The SaaS Foundation supports the platform and is not an
industry-specific module.

## 4. Core CRM Modules

Core modules are industry-independent and reusable. Implement shared
business behavior once.

  -----------------------------------------------------------------------
  Module                  Responsibility          Main domain entities /
                                                  concepts
  ----------------------- ----------------------- -----------------------
  Overview                Show business-level     Aggregated data;
                          activity and key        derived from other
                          metrics                 modules

  Contacts                Manage customers and    Contact, ContactTag,
                          their contact           ContactNote (if needed)
                          information             

  Staff                   Manage employees,       Staff,
                          roles, and work-related StaffSpecialization (or
                          details                 equivalent)

  Services                Manage the business     Service,
                          service catalog,        ServiceCategory (if
                          pricing, and duration   needed)

  Appointments            Manage bookings,        Appointment, status,
                          scheduling,             reminder (as required)
                          rescheduling, and       
                          cancellation            

  Activity Journal        Provide a chronological Activity /
                          record of important     ActivityEvent
                          business and system     
                          events                  
  -----------------------------------------------------------------------

### 4.1 Contacts

A Contact is a shared customer record used by Core and industry modules.

Potential capabilities:

-   Store customer name and contact details.
-   Store notes and tags.
-   Track the source of the contact, where available.
-   Display related appointments, calls, orders, vehicles, and service
    history.
-   Find or prevent duplicate contacts using a business-scoped,
    normalized identifier strategy.

Do not create separate customer tables for Beauty Salon and Auto
Service.

### 4.2 Staff

Staff represents a person working for a business.

Potential capabilities:

-   Store employee details and active/inactive status.
-   Associate roles and permissions.
-   Associate one or more specializations.
-   Define working schedules and availability where required.
-   Associate staff with services, appointments, or work orders.

Keep **Specialization** separate from **Service**:

-   Specialization describes a staff member's professional skill or
    category.
-   Service describes something the business sells or performs.
-   A staff member may have multiple specializations and provide
    multiple services.
-   A service may be provided by multiple staff members.

Use appropriate many-to-many relationships where required; inspect
existing schema before introducing new tables.

### 4.3 Services

Services is a shared catalog of offerings.

Common service information may include:

-   Name and description.
-   Category.
-   Price and currency.
-   Duration.
-   Active/inactive status.
-   Eligible staff or required specialization.
-   Industry-specific configuration when genuinely necessary.

Beauty-specific service behavior should extend the shared Service
concept rather than create a second, unrelated service catalog.

### 4.4 Appointments

Appointments is a shared scheduling capability.

Common information may include:

-   Business and customer.
-   Assigned staff member, if applicable.
-   Service, if applicable.
-   Start and end time.
-   Status.
-   Price snapshot, if appropriate.
-   Notes and creation source.
-   Cancellation or rescheduling information, where needed.

Required behavior:

-   Validate business working hours and relevant staff availability.
-   Prevent conflicting bookings according to business rules.
-   Handle timezone consistently.
-   Support create, reschedule, and cancel operations.
-   Record who or what initiated an operation (staff, admin, customer,
    AI agent).
-   Keep appointment status transitions controlled and validated on the
    backend.

Appointments may be used by different industries, but their workflows
can be extended. An Appointment is not a Repair Order.

### 4.5 Activity Journal

The Journal is a chronological record of meaningful events, not merely a
free-text notes area.

Possible events:

-   Contact created or updated.
-   Appointment created, rescheduled, completed, or cancelled.
-   Incoming or outgoing call.
-   AI agent interaction or CRM tool execution.
-   Repair order status change.
-   Important staff or administrative action.

Record actor/source, business, event type, related entity, timestamp,
and relevant safe metadata. Avoid storing secrets or unnecessary
sensitive call data in general activity records.

## 5. Industry-Specific Extensions

Industry modules add workflows and data that are not universal. They
must reuse Core CRM entities wherever possible.

### 5.1 Beauty Salon

  -----------------------------------------------------------------------
  Module / Capability     Responsibility          Reuse / domain concepts
  ----------------------- ----------------------- -----------------------
  Specialists             Represent beauty        Reuse Staff and
                          professionals and their StaffSpecialization
                          skills                  

  Beauty Services         Configure               Extend shared Service
                          beauty-specific service 
                          details                 

  Appointments            Beauty booking workflow Extend shared
                                                  Appointment

  Treatment History       Record procedures       TreatmentRecord and
                          performed for a         related details, if
                          customer                required

  Packages & Memberships  Optional future package Package, Membership
                          and membership          
                          management              
  -----------------------------------------------------------------------

Do not create duplicate Specialists, Contacts, Services, or Appointments
entities if the Core entities already represent those concepts
adequately.

Treatment records should be linked to the appropriate customer and,
where relevant, appointment, staff member, and service.

### 5.2 Auto Service

  -----------------------------------------------------------------------
  Module                  Responsibility          Main domain entities /
                                                  concepts
  ----------------------- ----------------------- -----------------------
  Vehicles                Register and manage     Vehicle
                          customer vehicles       

  Repair Orders           Manage repair jobs and  RepairOrder,
                          work orders             RepairOrderItem

  Diagnostics             Record inspections,     Diagnostic,
                          detected issues, and    DiagnosticIssue
                          recommendations         

  Parts & Inventory       Manage parts,           Part, InventoryItem /
                          materials, stock, and   StockMovement
                          usage                   

  Vehicle Service History Maintain vehicle        VehicleServiceRecord or
                          maintenance and repair  history derived from
                          history                 completed orders
  -----------------------------------------------------------------------

Vehicle information may include make, model, year, VIN, registration
number, and mileage where relevant.

**Appointment vs. Repair Order:**

-   Appointment = scheduled customer visit or time slot.
-   Repair Order = operational record of work performed or to be
    performed on a vehicle.
-   A Repair Order may be created from an Appointment, but the two
    records have different purposes and lifecycles.
-   A customer or vehicle may have multiple appointments and repair
    orders over time.

Do not force the salon Appointment data model to represent automotive
repair workflow.

## 6. Entity Reuse and Relationships

Apply these rules:

1.  Core entities are shared across all industries.
2.  Industry modules reference Core entities through explicit
    relationships.
3.  A shared entity may be used by several modules.
4.  Extend a shared entity only when the additional data or behavior is
    genuinely applicable or can be modeled safely as an extension.
5.  Create a new industry entity only for a distinct business concept.
6.  Avoid duplicating customer, staff, service, or appointment records.

Illustrative relationships (confirm cardinality and optionality against
actual business requirements):

``` text
Business
  +-- Contacts
  +-- Staff
  +-- Services
  +-- Appointments
  +-- Activities

Contact
  +-- Appointments
  +-- Treatment Records (Beauty Salon)
  +-- Vehicles (Auto Service)
  +-- Repair Orders (directly or through Vehicle, as appropriate)

Staff
  +-- Appointments
  +-- Treatment Records
  +-- Repair Orders

Vehicle
  +-- Repair Orders
  +-- Diagnostics
  +-- Vehicle Service History

Appointment
  +-- Contact
  +-- Staff (optional, depending on workflow)
  +-- Service (optional, depending on workflow)
  +-- Repair Order (optional link when an automotive workflow creates one)
```

Do not assume every relationship is mandatory. Define foreign keys,
cardinality, deletion behavior, and lifecycle rules from actual
requirements.

## 7. SaaS Multi-Tenancy and Data Isolation

The platform must support multiple independent businesses.

### 7.1 Tenant isolation

-   Every tenant-owned record must be scoped to its `business_id` (or
    the project's established tenant key).
-   Every read, update, delete, and relationship lookup must enforce
    tenant scope on the backend.
-   Never trust a client-supplied business identifier without validating
    the authenticated user's access to that business.
-   Prevent cross-tenant references, including references through
    related entities and AI agent tools.
-   Apply tenant isolation in database policies or backend authorization
    according to the existing stack.

### 7.2 Business configuration

A business should have configuration such as:

-   Industry type.
-   Timezone.
-   Currency and locale, if supported.
-   Working hours.
-   Enabled modules.
-   Business-specific workflow settings.

Do not hardcode industry assumptions into shared Core logic.

### 7.3 Authentication and authorization

Separate these concepts:

-   Authentication: who the user or agent is.
-   Tenant membership: which business they can access.
-   Role/permission: what actions they can perform.
-   Module entitlement: whether the business plan permits the
    functionality.
-   Module activation: whether the business has enabled the eligible
    module.

A request is allowed only when all relevant checks pass.

## 8. Module Registry, Industry Compatibility, and Plans

Modules are application capabilities, not business data entities. A
registry may be used to manage module availability.

Recommended logical configuration structures:

  Structure            Purpose
  -------------------- -------------------------------------------
  industries           Supported industry definitions
  modules              Module registry and metadata
  industry_modules     Industry-to-module compatibility
  business_modules     Modules enabled for a business
  subscription_plans   Subscription plan definitions
  plan_modules         Module entitlements included in each plan

These are logical structures, not a requirement to create these exact
tables if the current billing or configuration system already provides
equivalent functionality.

### 8.1 Module availability rules

A module may be enabled for a business only if:

1.  It is compatible with the business industry.
2.  The subscription plan permits it, if plan restrictions apply.
3.  The business has enabled it, where activation is configurable.
4.  The current user or agent has permission to use it.

Disabling a module must not delete its data. It should disable access
and functionality while preserving records, unless a separate,
explicitly authorized data-retention process says otherwise.

The backend must enforce module availability. Hiding a UI menu item is
not sufficient security.

## 9. AI Phone Agent Integration

Use one shared integration architecture for all industries.

AI agents must interact with CRM through authenticated backend APIs or a
controlled tool/service layer. Do not let agents access the database
directly.

### 9.1 Shared integration capabilities

-   Agent-to-business assignment.
-   Business-scoped authentication and authorization.
-   Tool/capability registry.
-   Permission checks for each operation.
-   Industry-specific workflow selection.
-   Input validation and business-rule enforcement.
-   Idempotency for operations that may be retried.
-   Execution and call logging.
-   Clear success, failure, and validation responses.

### 9.2 Example capabilities by industry

  -----------------------------------------------------------------------
  Beauty Salon                        Auto Service
  ----------------------------------- -----------------------------------
  Find or create Contact              Find or create Contact

  List Services                       Retrieve or register Vehicle

  Check staff availability            Retrieve vehicle information

  Create Appointment                  Check appointment availability

  Reschedule or cancel Appointment    Create Appointment

  Retrieve relevant Treatment History Create Repair Order when authorized

  Record call outcome                 Record call outcome
  -----------------------------------------------------------------------

These are example capabilities. The actual tool list must be based on
enabled modules, agent permissions, and supported workflows.

### 9.3 AI operation safety

-   Enforce tenant isolation and permissions on every tool call.
-   Validate all inputs and state transitions on the backend.
-   Do not rely on LLM prompts as the security boundary.
-   Prevent duplicate records or bookings when an agent retries a
    request.
-   Require confirmation or an approved workflow for consequential
    actions where appropriate.
-   Log the agent, business, action, result, timestamp, and related
    record.
-   Return only the minimum data needed by the agent.

## 10. Logical Data Model Guidance

Possible logical entity groups:

``` text
SAAS FOUNDATION
- Business
- BusinessMembership
- Role / Permission
- SubscriptionPlan
- Module
- BusinessModule

CORE CRM
- Contact
- ContactTag
- ContactNote
- Staff
- StaffSpecialization
- Service
- ServiceCategory
- Appointment
- Activity

BEAUTY SALON
- TreatmentRecord
- TreatmentProduct
- Package
- Membership

AUTO SERVICE
- Vehicle
- RepairOrder
- RepairOrderItem
- Diagnostic
- DiagnosticIssue
- Part
- InventoryItem
- VehicleServiceRecord

AI INTEGRATION
- AgentAssignment
- AgentPermission
- AgentToolExecution
- AgentCallLog
```

This is a conceptual inventory, not a mandatory table list. Some
concepts may be implemented as enums, join tables, event records, JSON
attributes, or existing structures depending on the codebase and data
requirements. Do not create every listed structure automatically.

For every proposed entity or table, define:

-   Purpose and ownership.
-   Primary key and tenant/business scope.
-   Fields and data types.
-   Required vs. optional fields.
-   Foreign keys and relationship cardinality.
-   Unique constraints and indexes.
-   Validation rules.
-   Lifecycle and status transitions.
-   Authorization rules.
-   Retention and deletion behavior.

## 11. Implementation Workflow for AI Coding Agents

**Do not immediately rewrite the CRM or generate all proposed tables.**
First inspect the actual project.

### Phase 1 --- Analyze

Inspect:

-   Repository structure and architectural conventions.
-   Frontend routes, pages, and reusable UI components.
-   Backend services, API endpoints, and authorization.
-   Database schema, migrations, constraints, and existing data.
-   Existing Beauty Salon and Auto Service workflows.
-   Current AI Phone Agent assignment and integration.
-   Tests, type checks, and deployment configuration.

Do not infer the stack or schema from this document. Read the codebase.

### Phase 2 --- Gap analysis

Compare the current implementation with this specification.

Produce a report containing:

-   Existing functionality that already meets the target.
-   Missing functionality.
-   Duplicated or overlapping entities and logic.
-   Conflicts between current implementation and target architecture.
-   Required database, API, backend, frontend, and agent changes.
-   Risks to existing data and workflows.

Reference actual files, tables, endpoints, and components where
possible.

### Phase 3 --- Implementation plan

Before editing code, propose ordered, incremental changes.

For each change, specify:

-   Goal and scope.
-   Files/components/services affected.
-   Database changes and migration strategy.
-   API and permission changes.
-   Dependencies.
-   Tests and acceptance criteria.
-   Risks and rollback approach.

Resolve architectural conflicts before implementation. Do not silently
discard existing behavior.

### Phase 4 --- Implement incrementally

-   Follow existing project conventions.
-   Reuse existing components, services, and entities where appropriate.
-   Avoid unnecessary rewrites and unrelated refactoring.
-   Use safe, reversible migrations.
-   Preserve existing records and identifiers.
-   Keep Core logic industry-independent.
-   Add industry-specific behavior through clear extensions.
-   Enforce tenant, role, plan, and module checks on the backend.
-   Update API contracts and frontend behavior together.
-   Keep changes small enough to review and test.

### Phase 5 --- Verify

Run relevant:

-   Unit and integration tests.
-   Database migration and relationship checks.
-   Type checks and linting.
-   Tenant-isolation and authorization tests.
-   Module activation and subscription-entitlement tests.
-   Beauty Salon workflow regression tests.
-   Auto Service workflow regression tests.
-   AI agent tool authorization and retry/idempotency tests.

Fix introduced failures before reporting completion. Do not claim tests
passed unless they were actually run.

## 12. Backward Compatibility and Data Safety

-   Do not drop, rename, or overwrite existing tables, columns, or
    records without a justified migration plan.
-   Prefer additive migrations and staged changes where practical.
-   Preserve existing business IDs, contact IDs, appointment IDs, and
    relationships.
-   If a data transformation is required, define validation, backup,
    migration, and rollback steps.
-   Maintain compatibility with existing clients and API consumers where
    required.
-   Do not disable a working feature merely because it is not described
    in this target architecture.
-   If existing behavior conflicts with this specification, document the
    conflict and propose a safe resolution before changing it.

## 13. Definition of Done

A change is complete only when:

-   It matches the approved implementation plan.
-   Core entities and logic are reused rather than duplicated.
-   Industry-specific workflows remain isolated from unrelated
    industries.
-   Tenant isolation and authorization are enforced server-side.
-   Module and subscription access are enforced server-side.
-   Existing Beauty Salon and Auto Service workflows still work.
-   AI agents can perform only authorized operations.
-   Database migrations preserve existing data.
-   Relevant automated checks have been run and results reported.
-   Documentation and API contracts are updated where necessary.

## 14. Required Final Implementation Report

After implementation, provide:

1.  Summary of changes.
2.  Files and components created or modified.
3.  Database tables, fields, constraints, and migrations changed.
4.  API endpoints or service contracts added or modified.
5.  Module and permission changes.
6.  AI agent integration changes.
7.  Tests executed and their actual results.
8.  Known limitations, unresolved issues, and follow-up work.

------------------------------------------------------------------------

## 15. Non-Negotiable Architectural Principles

1.  **One CRM platform, not separate CRMs per industry.**
2.  **Core first:** shared business functionality belongs in Core CRM.
3.  **Extend, do not duplicate:** industry modules reuse Core entities
    and services.
4.  **Tenant isolation by design:** every tenant-owned operation is
    business-scoped and backend-authorized.
5.  **Entitlements are not permissions:** plan access, module
    activation, and user/agent authorization are separate checks.
6.  **Backend is authoritative:** UI visibility and LLM instructions are
    never security controls.
7.  **Data safety:** preserve existing data and working behavior through
    controlled migrations.
8.  **Analyze before changing:** inspect the real codebase, identify
    gaps, and obtain an implementation plan before broad changes.
9.  **Incremental delivery:** implement and verify changes in small,
    reviewable stages.
10. **Evidence-based completion:** report only changes and tests that
    were actually completed.

**Final directive to the AI coding agent:** Treat this document as the
target product and architecture specification. Treat the existing
repository and database as the source of truth for current
implementation details. Analyze both, identify the gap, propose a safe
plan, and only then implement approved changes. Do not invent existing
schema, silently make destructive changes, or rewrite working
functionality without justification.
