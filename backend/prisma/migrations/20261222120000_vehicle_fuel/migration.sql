-- Vehicle fuel type (nullable: legacy rows have none).
ALTER TABLE "Vehicle" ADD COLUMN "fuel" TEXT;

-- auto_service: default list of fuel types the business can service.
-- Stored in the template config (new businesses copy the published version's
-- config at creation, NOT the code defaultConfig) and backfilled into
-- existing auto_service businesses that lack it — mirrors the makes backfill
-- in 20261219130000_auto_makes_contact_names. Without this the published
-- template has no fuelTypes and every business starts with an empty list.
UPDATE "CrmTemplateVersion"
SET config = config || jsonb_build_object('fuelTypes', '[
  "Gasoline","Diesel","Hybrid","Electric"
]'::jsonb)
WHERE NOT (config ? 'fuelTypes')
  AND "templateId" IN (SELECT id FROM "CrmTemplate" WHERE "industryKey" = 'auto_service');

UPDATE "Business"
SET config = config || jsonb_build_object('fuelTypes', '[
  "Gasoline","Diesel","Hybrid","Electric"
]'::jsonb)
WHERE industry = 'auto_service' AND NOT (config ? 'fuelTypes');
