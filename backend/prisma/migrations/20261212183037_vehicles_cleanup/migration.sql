-- Remove the vehicles module from the beauty_salon industry/template and
-- strip the legacy config.modules mirror from all stored configs.
DELETE FROM "IndustryModule" WHERE "moduleKey" = 'vehicles' AND "industryKey" = 'beauty_salon';

DELETE FROM "CrmTemplateModule"
WHERE "moduleKey" = 'vehicles'
  AND "templateId" IN (SELECT id FROM "CrmTemplate" WHERE "industryKey" = 'beauty_salon');

DELETE FROM "BusinessModule"
WHERE "moduleKey" = 'vehicles'
  AND "businessId" IN (SELECT id FROM "Business" WHERE industry = 'beauty_salon');

UPDATE "Business" SET config = config - 'modules' WHERE config ? 'modules';

UPDATE "CrmTemplateVersion" SET config = config - 'modules' WHERE config ? 'modules';
