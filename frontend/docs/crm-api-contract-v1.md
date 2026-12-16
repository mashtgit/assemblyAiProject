# CRM API contract v1 (snapshot, 09.12.2026)

Baseline for every CRM route change during the `crm-modernization-v2` program.
Machine-checked by `frontend/src/crm/api.contract.test.ts`: the JSON block below
is parsed by the test, so **edit it only together with an intentional,
recorded contract delta** (and note the delta in this file).

- 35 `crmApi` methods ↔ 35 backend paths (1:1; backend routes are registered
  under `/api/businesses…` in `backend/src/crm/routes/*`, `…/appointments|slots`
  in `backend/src/crm/routes/appointments.routes.ts`, `…/repair-orders` in
  `backend/src/crm/modules/*`).
- Paths are the exact strings the contract test produces with fixed fixtures
  (`businessId=b1`, `agentId=a1`, `contactId=c1/ct1`, `employeeId=e1`,
  `serviceId=s1`, `vehicleId=v1`, `repairOrderId=ro1`,
  `appointmentId=ap1`).

```json
{
  "listBusinesses": "GET /api/businesses",
  "listTemplates": "GET /api/templates",
  "createBusiness": "POST /api/businesses",
  "updateBusiness": "PUT /api/businesses/b1",
  "updateConfig": "PUT /api/businesses/b1/config",
  "deleteBusiness": "DELETE /api/businesses/b1",
  "listModules": "GET /api/businesses/b1/modules",
  "listBusinessAgents": "GET /api/businesses/b1/agents",
  "assignAgent": "POST /api/businesses/b1/agents/a1/assign",
  "listContacts": "GET /api/businesses/b1/contacts?q=q",
  "createContact": "POST /api/businesses/b1/contacts",
  "updateContact": "PUT /api/businesses/b1/contacts/c1",
  "deleteContact": "DELETE /api/businesses/b1/contacts/c1",
  "listEmployees": "GET /api/businesses/b1/employees",
  "createEmployee": "POST /api/businesses/b1/employees",
  "updateEmployee": "PUT /api/businesses/b1/employees/e1",
  "deleteEmployee": "DELETE /api/businesses/b1/employees/e1",
  "listServices": "GET /api/businesses/b1/services",
  "createService": "POST /api/businesses/b1/services",
  "updateService": "PUT /api/businesses/b1/services/s1",
  "deleteService": "DELETE /api/businesses/b1/services/s1",
  "listVehicles": "GET /api/businesses/b1/vehicles?contactId=ct1",
  "createVehicle": "POST /api/businesses/b1/vehicles",
  "updateVehicle": "PUT /api/businesses/b1/vehicles/v1",
  "deleteVehicle": "DELETE /api/businesses/b1/vehicles/v1",
  "listRepairOrders": "GET /api/businesses/b1/repair-orders?contactId=ct1",
  "createRepairOrder": "POST /api/businesses/b1/repair-orders",
  "updateRepairOrder": "PUT /api/businesses/b1/repair-orders/ro1",
  "deleteRepairOrder": "DELETE /api/businesses/b1/repair-orders/ro1",
  "listAppointments": "GET /api/businesses/b1/appointments?status=booked",
  "createAppointment": "POST /api/businesses/b1/appointments",
  "updateAppointment": "PUT /api/businesses/b1/appointments/ap1",
  "deleteAppointment": "DELETE /api/businesses/b1/appointments/ap1",
  "listSlots": "GET /api/businesses/b1/slots?day=2026-12-09&employeeId=e1",
  "getJournal": "GET /api/businesses/b1/journal?days=7"
}
```

## Recorded deltas (append, never rewrite history)

- 11.12.2026 — **+`listModules` → `GET /api/businesses/:businessId/modules`** (Task 5,
  the planned 29th path): returns `{modules:[{key,label,allowed,reason}]}` for frontend
  nav; no existing path or method changed. Admin routes `/api/admin/*` (Task 6) stay
  outside this contract.
- 11.12.2026 — backend-only CRUD `…/treatments` and `…/repair-orders` (Task 7) landed
  **outside this contract**: no `crmApi` methods yet (no frontend UI in Task 7), so the
  29↔29 count above is unchanged; wire frontend methods + snapshot when UI lands.
- 11.12.2026 — owner-only agent tool grants (Task 9) landed **outside this contract**:
  `GET /api/agents/:id/permissions` → `{actions: string[]}` and
  `PUT /api/agents/:id/permissions` with body `{actions: string[]}` (full replace,
  deny-by-default; action = CRM tool name from `crm/agent/tools/registry.ts`). No
  `crmApi` methods yet (no frontend UI in Task 9), so the 29↔29 count is unchanged.
- 12.12.2026 — **+`listTemplates` → `GET /api/templates`** (Task 11, the planned 30th
  path): published templates with their latest version for the Create-New-CRM wizard;
  `createBusiness` gained an optional `templateVersionId` body field (path unchanged,
  still `POST /api/businesses`). Admin `GET /api/admin/templates` (Task 11) stays
  outside this contract, like the other `/api/admin/*` routes.
- 12.12.2026 — **Task 12 final re-check**: all 30 contracted paths verified present
  in the backend (89 routes scanned). The 8 backend-only industry-module paths
  (Task 7 delta above; registered in `crm/index.ts`, no `crmApi` methods, no
  frontend pages) are enumerated explicitly:
  `GET|POST /api/businesses/:businessId/treatments`,
  `PUT|DELETE /api/businesses/:businessId/treatments/:id`,
  `GET|POST /api/businesses/:businessId/repair-orders`,
  `PUT|DELETE /api/businesses/:businessId/repair-orders/:id`.
  `/api/admin/*` and agent-permissions paths also remain outside this contract by
  design (see deltas above). No contract paths were added or removed in Task 12.
- 12.12.2026 — **+8 industry methods (Task B, backlog closure)**: the backend-only
  treatments/repair-orders CRUD from the Task 7 delta above gained `crmApi` methods
  (`listTreatments`/`createTreatment`/`updateTreatment`/`deleteTreatment`,
  `listRepairOrders`/`createRepairOrder`/`updateRepairOrder`/`deleteRepairOrder`)
  together with workspace pages; count 30→38. No existing path changed.
- 12.12.2026 — **+`deleteBusiness` → `DELETE /api/businesses/:businessId`** (owner-only;
  deletes tenant rows in FK-safe order, unbinds agents, cascades the rest); count 38→39.
  Same pass: +**vehicles removed from beauty_salon** (IndustryModule/template/business
  rows deleted) and the legacy `config.modules` mirror removed from the config shape
  (types, validators, defaults, PUT strip) — body-shape change only, no path changes.
- 16.12.2026 — **−4 treatments methods** (`listTreatments`/`createTreatment`/
  `updateTreatment`/`deleteTreatment`): the Treatments module was removed from the
  product (backend routes, `TreatmentRecord` table + migration, workspace page);
  count 39→35. No other path or method changed.
