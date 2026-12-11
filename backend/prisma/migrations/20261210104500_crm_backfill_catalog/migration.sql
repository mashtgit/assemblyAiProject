-- Task 4 backfill: seed tenant catalogs from existing data (G5 decision 2026-12-10).
-- Idempotent (ON CONFLICT DO NOTHING + deterministic ids), additive only: INSERT, no UPDATE/DELETE.
-- Source of truth stays where it was: Appointment.status and Employee.specialization are NOT modified.
-- ServiceCategory is intentionally not seeded — prod Service rows carry no category field.

-- 1) AppointmentStatus from Business.config.statuses (array order = sortOrder, kind copied as-is;
--    isFinal derives from kind: only "active" can still change).
INSERT INTO "AppointmentStatus" (id, "businessId", key, label, kind, "isFinal", "sortOrder", "createdAt", "updatedAt")
SELECT
  'apst_' || b.id || '_' || (s.elem->>'key'),
  b.id,
  s.elem->>'key',
  s.elem->>'label',
  s.elem->>'kind',
  (s.elem->>'kind') <> 'active',
  s.ord::int - 1,
  now(), now()
FROM "Business" b
CROSS JOIN LATERAL jsonb_array_elements(b.config::jsonb -> 'statuses') WITH ORDINALITY AS s(elem, ord)
WHERE b.config::jsonb -> 'statuses' IS NOT NULL
  AND s.elem->>'key' IS NOT NULL
ON CONFLICT ("businessId", key) DO NOTHING;

-- 2) Specialization from Employee.specialization, split on commas, exact strings only (no fuzzy
--    merge): key = lowercase slug. Non-Latin names yield an empty slug and are skipped — none in
--    prod as of 2026-12-10; if they appear later, seed them by hand before relying on the catalog.
INSERT INTO "Specialization" (id, "businessId", key, name, "createdAt", "updatedAt")
SELECT
  'spec_' || e."businessId" || '_' || s.slug,
  e."businessId",
  s.slug,
  min(trim(el.v)),
  now(), now()
FROM "Employee" e
CROSS JOIN LATERAL unnest(string_to_array(e.specialization, ',')) AS el(v)
CROSS JOIN LATERAL (
  SELECT trim(both '-' from lower(regexp_replace(trim(el.v), '[^A-Za-z0-9]+', '-', 'g'))) AS slug
) s
WHERE e.specialization IS NOT NULL
  AND trim(el.v) <> ''
  AND s.slug <> ''
GROUP BY e."businessId", s.slug
ON CONFLICT ("businessId", key) DO NOTHING;

-- 3) StaffSpecialization links (composite same-business FKs are satisfied by the join conditions).
INSERT INTO "StaffSpecialization" (id, "businessId", "employeeId", "specializationId", "createdAt")
SELECT
  'stsp_' || e.id || '_' || s."key",
  e."businessId",
  e.id,
  s.id,
  now()
FROM "Employee" e
CROSS JOIN LATERAL unnest(string_to_array(e.specialization, ',')) AS el(v)
JOIN "Specialization" s
  ON s."businessId" = e."businessId"
 AND s."key" = trim(both '-' from lower(regexp_replace(trim(el.v), '[^A-Za-z0-9]+', '-', 'g')))
WHERE e.specialization IS NOT NULL
  AND trim(el.v) <> ''
ON CONFLICT ("businessId", "employeeId", "specializationId") DO NOTHING;
