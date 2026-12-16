-- Purge the removed Treatments module from the module registry.
-- Single DELETE on CrmModule cascades to IndustryModule, PlanModule,
-- BusinessModule and CrmTemplateModule (all FKs are ON DELETE CASCADE),
-- so compatibility rows, plan entitlements, business activations and
-- template defaults go away together.
DELETE FROM "CrmModule" WHERE "key" = 'treatments';
