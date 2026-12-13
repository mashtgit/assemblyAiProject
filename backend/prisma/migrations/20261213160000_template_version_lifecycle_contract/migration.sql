-- Contract: drop legacy template-scoped lifecycle/module-default columns.
-- Version-scoped replacements (CrmTemplateVersion.lifecycle,
-- CrmTemplateModule.versionId) shipped in the expand migration and were
-- backfilled and verified by preflight queries before this ran.

ALTER TABLE "CrmTemplateModule" DROP CONSTRAINT "CrmTemplateModule_templateId_fkey";
ALTER TABLE "CrmTemplateModule" DROP COLUMN "templateId";
ALTER TABLE "CrmTemplate" DROP COLUMN "lifecycle";
