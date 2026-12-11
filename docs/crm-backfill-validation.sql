-- CRM backfill validation (Task 4) — READ-ONLY.
-- Run against an isolated restore of prod BEFORE applying any backfill/constraint:
--   type docs/crm-backfill-validation.sql | railway ssh --service Postgres -- psql -U postgres -d <restore_db>
-- Expected: (a) and (b) return ZERO rows; (c) lists distinct Employee.specialization values
-- (IDs only, no names/phones — offending-row reports must stay free of PII).

-- (a) rows whose parent is missing (orphan references)
SELECT 'appointment_missing_contact' AS issue, a.id AS child_id, a."contactId" AS parent_id
FROM "Appointment" a
LEFT JOIN "Contact" c ON c.id = a."contactId"
WHERE a."contactId" IS NOT NULL AND c.id IS NULL
UNION ALL
SELECT 'appointment_missing_employee', a.id, a."employeeId"
FROM "Appointment" a
LEFT JOIN "Employee" e ON e.id = a."employeeId"
WHERE a."employeeId" IS NOT NULL AND e.id IS NULL
UNION ALL
SELECT 'appointment_missing_service', a.id, a."serviceId"
FROM "Appointment" a
LEFT JOIN "Service" s ON s.id = a."serviceId"
WHERE a."serviceId" IS NOT NULL AND s.id IS NULL
UNION ALL
SELECT 'appointment_missing_vehicle', a.id, a."vehicleId"
FROM "Appointment" a
LEFT JOIN "Vehicle" v ON v.id = a."vehicleId"
WHERE a."vehicleId" IS NOT NULL AND v.id IS NULL
UNION ALL
SELECT 'vehicle_missing_contact', v.id, v."contactId"
FROM "Vehicle" v
LEFT JOIN "Contact" c ON c.id = v."contactId"
WHERE c.id IS NULL;

-- (b) child/parent businessId mismatch (cross-tenant references)
SELECT 'appointment_contact_business_mismatch' AS issue, a.id AS child_id, c.id AS parent_id
FROM "Appointment" a
JOIN "Contact" c ON c.id = a."contactId"
WHERE c."businessId" <> a."businessId"
UNION ALL
SELECT 'appointment_employee_business_mismatch', a.id, e.id
FROM "Appointment" a
JOIN "Employee" e ON e.id = a."employeeId"
WHERE e."businessId" <> a."businessId"
UNION ALL
SELECT 'appointment_service_business_mismatch', a.id, s.id
FROM "Appointment" a
JOIN "Service" s ON s.id = a."serviceId"
WHERE s."businessId" <> a."businessId"
UNION ALL
SELECT 'appointment_vehicle_business_mismatch', a.id, v.id
FROM "Appointment" a
JOIN "Vehicle" v ON v.id = a."vehicleId"
WHERE v."businessId" <> a."businessId"
UNION ALL
SELECT 'vehicle_contact_business_mismatch', v.id, c.id
FROM "Vehicle" v
JOIN "Contact" c ON c.id = v."contactId"
WHERE c."businessId" <> v."businessId";

-- (c) distinct Employee.specialization values (G5 mapping input: exact strings, split on comma)
SELECT e."businessId", e.specialization, count(*) AS employees
FROM "Employee" e
GROUP BY e."businessId", e.specialization
ORDER BY e."businessId", e.specialization;
