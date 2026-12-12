-- Remove cross-industry module rows left over from template copies:
-- repair_orders must not exist for beauty_salon, treatments must not exist
-- for auto_service (industry compatibility already excludes them; these
-- disabled BusinessModule rows are unreachable garbage). Template rows are
-- deleted defensively too (already clean on prod).
DELETE FROM "CrmTemplateModule"
WHERE ("moduleKey" = 'repair_orders' AND "templateId" IN (SELECT id FROM "CrmTemplate" WHERE "industryKey" = 'beauty_salon'))
   OR ("moduleKey" = 'treatments' AND "templateId" IN (SELECT id FROM "CrmTemplate" WHERE "industryKey" = 'auto_service'));

DELETE FROM "BusinessModule"
WHERE ("moduleKey" = 'repair_orders' AND "businessId" IN (SELECT id FROM "Business" WHERE industry = 'beauty_salon'))
   OR ("moduleKey" = 'treatments' AND "businessId" IN (SELECT id FROM "Business" WHERE industry = 'auto_service'));
