# Code Audit — 2026-12-12

**What this repo does:** CallMax — a voice-agent SaaS: customers create AI
agents that answer calls (AssemblyAI STT/TTS cascade over Twilio), manage
phone numbers and LLM/TTS configs from a dashboard, and run a multi-tenant
CRM (businesses, contacts, staff, services, appointments, journal) that
agents can also operate by voice tools. Frontend: React SPA on Cloudflare
Pages; backend: Fastify + Prisma/Postgres on Railway; platform-admin API
behind a static bearer token.

**Load assumed:** one backend instance, a handful of businesses (prod: 3),
low concurrent calls, owner-operated. Findings are judged against that
load, not against thousands of tenants.

**Methods used, in order:**

1. `ponytail-audit` skill — whole-repo pass (bugs, risks, scale, missing
   tests, speed, lean code), performed by the main agent.
2. `code-review` skill — Standards axis and Spec axis as two parallel
   sub-agents over `git diff e7078ff...HEAD` (the backlog-closure commits
   `04c6c82`, `de35bb9`, `23388b3`). Their reports are reproduced in
   §3–§4, lightly cleaned, not merged with §2.
3. Security pass — the `security-scanner` sub-agent was attempted three
   times and failed (provider 502 / organisation rate limit). The pass was
   then performed by the main agent directly over the same checklist
   (session/CSRF, tenant isolation, Twilio boundary, injection/SSRF,
   secrets, admin surface, rate limiting, frontend sinks). §5.
4. `gitnexus-exploring` skill — index built with `npx gitnexus analyze`
   (4293 nodes, 8065 edges, 198 flows). Structural `context` queries work;
   keyword `query` is degraded ("FTS indexes missing"). §6.

Automated evidence during the audit: backend `npm audit` (7 vulns, §2 #9);
frontend audit already at 0 (fixed 2026-12-12, commit `ac71db7`).

---

## 1. Must fix

### 1. Cross-site request forgery surface on mutating POST endpoints
(`backend/src/routes/auth.routes.ts:21-30`, `backend/src/server.ts:33-40`, `backend/src/security.ts`)

- **What this is:** The session cookie is `httpOnly` and `Secure` in prod,
  but `SameSite=None` (required because the Pages frontend and the Railway
  API are different sites). No `Origin` check exists anywhere in the backend.
- **Problem:** A page the owner visits while logged in can auto-submit a
  hidden cross-site form (`application/x-www-form-urlencoded`, parsed by
  `@fastify/formbody`) with the victim's cookie attached. Creating junk
  bookings/contacts/businesses under the victim's accounts is possible for
  POST endpoints (sub-resource creates still need a businessId cuid, which
  limits reach; POST `/api/businesses` needs none). PUT/DELETE need a
  preflighted content type, so they are not reachable this way.
- **Fix:** ~10 lines: in `registerSecurity`, add a `preHandler` that, for
  non-GET/HEAD/OPTIONS requests carrying a session cookie, rejects when the
  `Origin` header is present and not in the allowlist
  (`config.frontendUrl` + localhost dev). Nothing else changes.
- **If we skip it:** A logged-in owner who opens a malicious page can get
  unwanted records created in their CRM. Reading data stays blocked by CORS.

### 2. Two requests can book the same employee into the same slot
(`backend/src/crm/services/appointments.ts:135-145`, `:245`)

- **What this is:** `createAppointment` checks `findConflict(...)`, then
  inserts. The check and the insert are two separate queries with no lock.
- **Problem:** Two simultaneous requests for the same employee and time
  (double-click, two staff members, agent + owner at once) both pass the
  check and both insert — a double booking. The same pattern exists on the
  reschedule path (`:245`).
- **Fix:** Wrap check+insert in one transaction guarded by
  `SELECT pg_advisory_xact_lock(hashtext(employeeId))` (one lock row per
  employee; `employeeId` null skips the lock and the conflict check).
- **If we skip it:** Occasional double bookings need manual cleanup; risk
  grows with every added staff member and agent calls.

### 3. Agent idempotency keys are never supplied by the voice bridge
(`backend/src/voice/byoBridge.ts:641-645`, `backend/src/crm/agent/tools/executor.ts:78,191`)

- **What this is:** The executor supports durable idempotency
  (`withIdempotency`, Task 10), but the bridge calls
  `executeCrmTool(ctx, { tool, input })` — no `idempotencyKey`, ever.
- **Problem:** When the LLM retries a tool call after an ambiguous failure,
  there is no dedupe: `create_contact` retries hit the phone-unique
  constraint and surface as errors; `create_appointment` retries return
  `slot_taken` to the model, which then tells the caller the booking failed
  although it succeeded.
- **Fix:** Pass the LLM tool-call id (`pendingTool.id`) as `idempotencyKey`
  in the bridge dispatch — the plumbing already exists end to end.
- **If we skip it:** Voice bookings intermittently "fail" to the caller
  after actually succeeding; retries create error noise in the journal.

### 4. New industry tabs keep stale drafts across a business switch
(`frontend/src/crm/pages/Workspace.tsx:56-58`) — flagged by both review axes

- **What this is:** The workspace keys `ContactsTab`/`AppointmentsTab` by
  `businessId` so switching business remounts them clean. The three new
  tabs (`VehiclesTab`, `TreatmentsTab`, `RepairOrdersTab`) have no `key`.
- **Problem:** The switcher preserves the sub-page. The new tabs refetch
  their lists on switch but keep `draft`/`editing` — a form holding the
  previous business's contact/vehicle ids can be submitted against the new
  business. The backend rejects cross-business ids (404), so this is broken
  UX and confusing errors, not a data leak.
- **Fix:** Add `key={businessId}` to the three new routes (and, for
  consistency, to `EmployeesSection`/`ServicesSection`/`JournalTab`/
  `ParamsTab`, which have the same latent issue).
- **If we skip it:** Users see wrong-business submit errors after switching
  businesses mid-form.

### 5. Editing a treatment shifts its time by the timezone offset
(`frontend/src/crm/components/tabs/TreatmentsTab.tsx` — `edit()`/`save()`)

- **What this is:** `performedAt` is stored as a UTC ISO string. On edit,
  the code puts `performedAt.slice(0,16)` (UTC wall time) into a
  `datetime-local` input; on save it parses that as *local* time and
  converts back to ISO.
- **Problem:** Every edit of a treatment moves its timestamp by the user's
  UTC offset (e.g. −3h from UTC−3). Repeated edits keep shifting it.
- **Fix:** Convert with the business timezone both ways (the codebase
  already has `zonedWallToUtc` patterns in `appointments/slots.ts`), or
  treat the value as a plain date-time string end to end.
- **If we skip it:** Treatment history times silently drift on every edit.

## 2. Should fix

### 6. Treatments and repair orders cannot be linked to an appointment from the UI
(`frontend/src/crm/components/tabs/TreatmentsTab.tsx`, `RepairOrdersTab.tsx`) — Spec axis

- **What this is:** The API types carry `appointmentId` (plan Task B;
  spec §5.1: link treatment to customer and, where relevant, appointment,
  staff, service). Neither tab renders an appointment field.
- **Problem:** The link can never be created or edited from the UI, even
  though the backend accepts and stores it.
- **Fix:** Add an optional appointment select (populated from
  `listAppointments`) to both forms — same pattern as the existing selects.
- **If we skip it:** Journal/history views cannot connect treatments and
  repair orders to the visit they belong to.

### 7. The transactional outbox is dead code; journal writes fail silently
(`backend/src/crm/services/outbox.ts`, `backend/src/crm/services/activity.ts:46-48`)

- **What this is:** `enqueueOutbox`/`runOutboxAttempt` have **zero callers**
  in `backend/src` — nothing enqueues events and nothing drains the table.
  Journal writes go through `recordActivity`, which swallows every error
  without logging, even inside a transaction.
- **Problem:** The "durable outbox" from Task 10 does nothing in prod, and
  a failing journal insert (DB hiccup, bad metadata) loses the journal row
  with no trace anywhere.
- **Fix:** Pick one: (a) wire `enqueueOutbox` into the mutating CRM
  services and drain it from a small worker — the infrastructure exists;
  or (b) delete `outbox.ts` and add one `log.warn` line in
  `recordActivity`'s catch. Either is small; (b) is the leaner honest state.
- **If we skip it:** Dead code keeps suggesting durability that isn't there,
  and journal gaps stay invisible.

### 8. Call-lifecycle DB writes swallow errors without a log
(`backend/src/routes/twilioMedia.routes.ts:672,838,855`)

- **What this is:** Three fire-and-forget writes (terminal status,
  `assemblySessionId`, `twilioCallSid`) end with `.catch(() => {})`.
- **Problem:** A transient DB failure silently leaves a Call row missing
  its session id / Twilio SID / final status. Downstream cost/recording
  resolution and journal backfill then operate on wrong data.
- **Fix:** `.catch((e) => app.log.warn({ e }, "call write failed"))` —
  keep the swallow, add the log line.
- **If we skip it:** Rare wrong call records with no clue in the logs.

### 9. Backend dependencies: 7 audit vulnerabilities
(`backend/package-lock.json`)

- **What this is:** `npm audit` on the backend reports 7 (2 moderate,
  5 high): `ws` 8.x (high, runtime WebSocket library), `effect` and
  `deepmerge-ts` (high, Prisma-internal), `uuid` via `gaxios` (moderate).
- **Problem:** `ws` ships in the running server; the Prisma-internal ones
  are mostly build-time surface. All predate the CRM program.
- **Fix:** `npm audit fix` in `backend/`, then full test suite + build
  (same procedure that just took frontend to 0). Separate commit.
- **If we skip it:** Known-vulnerable `ws` stays in the call path; audit
  noise hides future real findings.

### 10. Risky logic without a failing test
(wizard flow; new tabs' save/edit/delete; admin Templates page UI)

- **What this is:** The Create-New-CRM wizard (`CreateBusiness.tsx`, the
  main creation path) has no component test — route tests assert only the
  link href. The three new tabs test rendering only; create/edit/delete
  flows, the 409-duplicate path, and the admin Templates
  publish/archive buttons have no UI tests (their APIs are tested).
- **Problem:** A regression in the wizard or tab forms ships silently;
  several bugs in §3 were found by review precisely because no test
  exercises these flows.
- **Fix:** One route test that walks the wizard (industry → template →
  details → review → create), one save-flow test per new tab pattern
  (shared skeleton — test once on Treatments, mirror cheaply).
- **If we skip it:** The newest UI is the least protected code in the repo.

### 11. "Permissions saved" banner can never be seen
(`frontend/src/pages/dashboard/AgentPermissionsPanel.tsx`, `Agents.tsx`) — both axes

- **What this is:** On save: `setSaved(true); onClose();` — and the parent
  unmounts the panel on close, so the banner never renders in the real app.
  The unit test masks it (mock `onClose` is a no-op).
- **Problem:** Dead code that looks like user feedback; the test gives
  false confidence.
- **Fix:** Delete the `saved` state (closing the panel *is* the feedback),
  or delay `onClose` by ~1.2s to show it. Deletion is smaller.
- **If we skip it:** Users get no confirmation either way; dead code stays.

### 12. Unbounded list endpoints — VERIFIED ALREADY CAPPED (no fix needed)

- **Check:** every tenant list already carries a cap — contacts/employees/
  services/vehicles `take: 100`, appointments `take: 500`, journal 200,
  treatments/repair-orders 100, executor searches 100. The remaining
  uncapped `findMany`s are per-user lists (own agents, own phone numbers)
  and platform catalogs (TTS configs, gateway models, industries) that are
  small by construction. Finding closed during the fix pass; no code change.

## 3. Nice to have

### 13. Sessions cannot be revoked; default TTL is 7 days
(`backend/src/auth/session.ts`, `backend/src/config.ts:46`)

Stolen cookie stays valid until expiry; logout only clears the browser
cookie. Acceptable for an owner-operated product; revisit (shorter TTL or
a token-version column) if the user base grows.

### 14. No Content-Security-Policy anywhere
(`backend/src/security.ts:34`, frontend has no `_headers` file)

Helmet runs with `contentSecurityPolicy: false` (needed for cross-origin
audio), and Cloudflare Pages serves the SPA without a CSP header. React
escapes by default and no `dangerouslySetInnerHTML` exists in `frontend/src`,
so this is defense-in-depth only: add a Pages `_headers` CSP later.

### 15. Grok TTS stub code with placeholder parameters
(`backend/src/voice/tts/pipelines/grok-tts/params.ts` — TODO comments)

Speculative adapter skeleton ("fill in when the real adapter lands").
Lean: delete until the adapter is actually built; git history keeps it.

### 16. `config.modules` legacy mirror is a second source of truth
(`backend/src/crm/routes/businesses.routes.ts:157` — documented `shortcut:`)

Policy reads `BusinessModule`; the legacy config mirror is synced on PUT.
Documented shortcut with a named limit — not a bug today. Remove the
mirror in a future migration when `config` is next touched.

### 17. Tool-name list duplicated between frontend and backend
(`frontend/src/pages/dashboard/AgentPermissionsPanel.tsx`, `backend/src/crm/agent/tools/registry.ts`)

The 9-name array must change in two places (order matters for saves).
A comment marks the sync point; no shared source exists in-repo. Cheap
guard: a backend test already pins the registry; add the frontend list to
the contract test if a 10th tool is ever added.

### 18. Migration adds `ON UPDATE CASCADE` beyond the reviewed expectation
(`backend/prisma/migrations/20261212163030_crm_composite_fk/migration.sql`) — Spec axis

Prisma's default; FK targets are `(businessId, id)` unique pairs whose
`id` values never update in practice. Harmless, noted for the record.

---

## Standards axis (code-review, verbatim-cleaned)

**Hard violations**

1. **New tabs not keyed by business** — `Workspace.tsx:56-58` adds the three
   tabs without `key`, breaking the file's own invariant (ll. 19–20) and
   global AGENTS §3 "match existing style". Stale `draft`/`editing` survive
   a business switch. (Pre-existing `JournalTab`/`ParamsTab` also omit it.)
2. **Dead `saved` banner** — unreachable due to same-tick unmount; violates
   global §2/§3 (minimum code, clean up your own mess). The unit test masks
   it with a no-op `onClose`.
3. **Non-additive migration in one step** — the composite-FK migration drops
   and re-adds constraints with no preceding cleanup migration, against the
   README's "expand → backfill → enforce" rule. *Auditor note: the risk was
   retired procedurally before merge — prod pre-check returned 0 violations
   and a fresh dump was taken (see ledger); the diff alone doesn't show it.*

**Judgement calls (smells, mitigated by house convention)**

- *Duplicated Code*: `VehiclesTab` re-implements `ContactsTab`'s
  `VehiclesSection` skeleton; all tabs copy the same shape (house style —
  every existing tab does this).
- *Duplicated Code / Shotgun Surgery*: `CRM_TOOL_NAMES` mirror (finding 17).
- *Test asymmetry*: no `VehiclesTab` route test; no save/edit/delete tests
  for the new tabs (finding 10).

**Verified compliant:** contract delta recorded (30→38) per the contract
doc's own rule; panel tests exist (load/order/error); FK targets have
`@@unique([businessId, id])`; `maxLength`s match backend validators;
migration SQL is Prisma-generated shape like precedents.

## Spec axis (code-review, verbatim-cleaned)

**Missing / partial**

- **`appointmentId` linking absent from both new tabs** (finding 6). Plan
  Task B types include it; spec §5.1 asks for customer + appointment +
  staff + service linkage. The API accepts it; the UI can never set it.

**Scope creep (minor)**

- Panel gained optional `agentName` prop and a "Permissions saved" banner
  beyond plan Task C's `{ agentId, onClose }` (see also finding 11).
- Migration adds `ON UPDATE CASCADE` (finding 18).

**Implemented but wrong**

- **Tabs not remounted on business switch** (finding 4) — stale drafts;
  backend still rejects cross-business submits, so UX, not isolation.
- **"Permissions saved" banner unreachable** (finding 11).
- **`performedAt` round-trip shifts time** (finding 5).

Everything else in the plan is faithfully implemented: 5 composite FKs with
`Restrict`, contract 30→38, nav gating by `GET /modules`, 9-tool registry
mirror matching `registry.ts:3-13`, deny-all via `PUT []`, duplicate-number
409 surfaced through `body.error`.

## Security pass (main agent; sub-agent unavailable)

**Verified good:** HMAC-signed sessions with expiry and constant-time
verify (`auth/session.ts`); cookie flags correct per environment
(`httpOnly`, `Secure` in prod); OAuth `state` cookie + fixed redirect
targets (no open redirect); per-tenant Twilio HMAC-SHA1 webhook validation
by `AccountSid` with no unused bypass branch; media-stream tokens
HMAC-bound to call+agent with 4h expiry; `assertPublicHttpsUrl` SSRF guard
on custom LLM URLs at save, publish-probe, and per-call; zero raw SQL in
`backend/src`; API keys never returned (hasKey + last4;
`publishedConfig` snapshots are key-free by construction); tenant isolation
coverage complete (`requireMembership` on every tenant route,
`assertSameBusiness` in services, composite FKs as DB backstop); global
rate-limit 300/min + stricter auth limits; helmet headers; CORS pinned to
the single frontend origin with credentials; no
`dangerouslySetInnerHTML` and no `localStorage` tokens in the frontend.

**Findings:** #1 (CSRF), #9 (dependency audit), #13 (no revocation),
#14 (no CSP). The admin token in `sessionStorage` and the `SameSite=None`
choice are documented, accepted design (backend remains authoritative);
the residual risk is XSS→token theft, with no XSS sink found in the SPA.

## GitNexus pass

Index built fresh (`npx gitnexus analyze`: 4293 nodes / 8065 edges /
198 flows — note: `AGENTS.md` in the working tree is deleted, so its
GitNexus instructions block is currently absent; the index itself is
committed-agnostic and works). Structural `context` queries confirm
expected wiring: `createAppointment` ← HTTP routes + executor `dispatch`;
`executeCrmTool` processes fan out to policy/idempotency/helpers as
designed. Two limitations: (1) keyword `query` is degraded — FTS indexes
are missing (suggested `gitnexus analyze --force`); (2) the voice bridge's
call to `executeCrmTool` is invisible to the graph (it goes through the
`deps` object; only tests appear as callers), so impact analysis
underestimates the bridge↔executor coupling — a change to the executor
signature would look "test-only" to static tooling.

---

**Verdict:** Healthy core, three real defects to fix first — CSRF (#1),
double-booking race (#2), unwired idempotency key (#3) — plus the two
user-visible UI bugs the review axes caught (#4, #5). Everything else is
hygiene with small, named fixes.

**Lean:** -70 lines, -0 dependencies possible (dead outbox + grok stub;
minus the one-line `key` additions).

**Not checked:** full read of `byoBridge.ts` (700+ lines, sampled around
tool dispatch) and Twilio webhook handler bodies beyond the signature
gate; `Agents.tsx` beyond the sampled regions; vendor SDK behavior
(AssemblyAI/Gemini/Twilio); CI/CD and Railway/Cloudflare dashboard config;
DB query plans/index adequacy beyond constraints; load testing (none run);
accessibility/mobile UX; history-wide secret scanning (no gitleaks run);
the live voice call (owner manual step, already tracked).

---

## Fix status (2026-12-12, same day — owner directed "fix everything")

| # | Status | Commit / note |
|---|---|---|
| 1 CSRF | ✅ fixed | `d22b3f0` — Origin allowlist in `onRequest` (before body parsing); tests in `security.headers.test.ts` |
| 2 Double-booking race | ✅ fixed | `d6c46aa` — per-employee advisory lock in tx around check+write (create + update); integration race test (6 parallel → exactly 1). Seed gotcha found: `findConflict` reads config via BusinessMember — without a member row it never conflicts |
| 3 idempotencyKey unwired | ✅ fixed | `fa98a9f` — bridge passes LLM tool-call `id`; runtime test pins it |
| 4 Tabs not keyed | ✅ fixed | `064c1ad` — `key={businessId}` on all workspace tabs (latent: the Workspace null-loading gate already remounted on switch; keys align the documented invariant regardless) |
| 5 performedAt TZ shift | ✅ fixed | `064c1ad` — `isoToLocalInputValue` + `zonedDateTimeToIso` round-trip in business tz, tests in `crm/time.test.ts` |
| 6 appointmentId linking | ✅ fixed | `064c1ad` — optional appointment selects in Treatments/RepairOrders tabs |
| 7 Dead outbox | ✅ removed | `efec562` — `outbox.ts` deleted (table stays, harmless), outbox tests removed, `recordActivity` now logs failures |
| 8 Swallowed call writes | ✅ fixed | `efec562` — warn logs on the 3 fire-and-forget Call writes |
| 9 Backend audit vulns | ⚠️ partial | `9e58441` — `ws` bumped, `google-auth-library` 9→10 (uuid/gaxios moderates gone), full suite green. Remaining 4 high are Prisma-internal (`effect`, `deepmerge-ts`, `@prisma/config`, `prisma`) and need a Prisma 6→7 major upgrade — deliberately not forced in this pass |
| 10 Missing tests | ✅ fixed | `3928ff3` — wizard walk, vehicles page, treatment save flow, admin TemplatesPage publish flow; review pass added treatment edit, repair-order duplicate-409, and archive flows |
| 11 Dead saved banner | ✅ fixed | `4539415` — banner state deleted; panel test updated |
| 12 Unbounded lists | ✅ verified already capped | contacts/employees/services/vehicles `take: 100`, appointments 500, journal 200 — report corrected above |
| 13 Session revocation | accepted | Stateless HMAC by design; `SESSION_TTL_SECONDS` env knob exists (default 7d) |
| 14 No CSP | ✅ mitigated | `c13f21a` — report-only CSP + nosniff/referrer headers via Pages `_headers`; tighten to enforcing after reviewing reports |
| 15 Grok stub | skipped (by design) | Provider stubs are the documented adapter architecture (`catalog.ts`); deletion is a cross-cutting refactor with no security/correctness gain |
| 16 config.modules mirror | ✅ fixed (after appendix was written) | `400f76c` — owner-directed vehicles cleanup removed the mirror entirely (types, validators, PUT strip, ParamsTab checkbox, DB data) |
| 17 Tool-name duplication | ✅ guarded | `4539415` — panel test pins exactly the 9 registry names in order |
| 18 ON UPDATE CASCADE | skipped (harmless) | Prisma default in an already-applied, checksum-locked migration; FK target ids never update |

Full verification after fixes: backend 71 files/815 tests passed +1 skipped
(816 total, race test skipped by design in unit mode) — `npm test` green;
integration 3 files/13 tests green (race test runs only under the integration
config, which forces `DATABASE_URL=TEST_DATABASE_URL`); frontend 15 files/84
tests green; both builds exit 0.

**Post-fix code review (requesting-code-review, 2026-12-12):** range
`23388b3...617aab2` reviewed; appendix claims verified against HEAD with
two real regressions found and subsequently fixed — C1 journal-write-inside-
transaction phantom-commit risk → savepoint-confined journal writes
(`0cba850`), I1 idempotency key degrading to tool name → empty-id guard
(`befa3fd`); plus reviewer minors folded in (64-bit lock key, idempotency
tx timeout, CSRF guard hardening, legacy `modules` strip on create paths,
clearable `performedAt`, contact-filtered appointment selects, single-pass
reference loads, edit/409/archive tests, CSP report collector).
