-- CreateTable
CREATE TABLE "CrmTemplate" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "industryKey" TEXT NOT NULL,
    "lifecycle" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTemplateVersion" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "config" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmTemplateModule" (
    "templateId" TEXT NOT NULL,
    "moduleKey" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmTemplateModule_pkey" PRIMARY KEY ("templateId","moduleKey")
);

-- CreateTable
CREATE TABLE "BusinessTemplate" (
    "businessId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "CrmTemplate_key_key" ON "CrmTemplate"("key");

-- CreateIndex
CREATE UNIQUE INDEX "CrmTemplateVersion_templateId_version_key" ON "CrmTemplateVersion"("templateId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "BusinessTemplate_businessId_key" ON "BusinessTemplate"("businessId");

-- CreateIndex
CREATE INDEX "BusinessTemplate_versionId_idx" ON "BusinessTemplate"("versionId");

-- AddForeignKey
ALTER TABLE "CrmTemplate" ADD CONSTRAINT "CrmTemplate_industryKey_fkey" FOREIGN KEY ("industryKey") REFERENCES "Industry"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTemplateVersion" ADD CONSTRAINT "CrmTemplateVersion_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "CrmTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTemplateModule" ADD CONSTRAINT "CrmTemplateModule_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "CrmTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmTemplateModule" ADD CONSTRAINT "CrmTemplateModule_moduleKey_fkey" FOREIGN KEY ("moduleKey") REFERENCES "CrmModule"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessTemplate" ADD CONSTRAINT "BusinessTemplate_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessTemplate" ADD CONSTRAINT "BusinessTemplate_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "CrmTemplateVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seeds (Task 6): the two existing industry configs as v1 published templates.
-- Config mirrors backend/src/crm/settings/industry-templates.ts (no timezone; applied at creation).
INSERT INTO "CrmTemplate" (id, key, name, "industryKey", lifecycle, "createdAt", "updatedAt") VALUES
  ('tpl_beauty_salon', 'beauty_salon', 'Beauty Salon', 'beauty_salon', 'published', now(), now()),
  ('tpl_auto_service', 'auto_service', 'Auto Service', 'auto_service', 'published', now(), now())
ON CONFLICT (key) DO NOTHING;

INSERT INTO "CrmTemplateVersion" (id, "templateId", version, config, "createdAt") VALUES
  ('tplv_beauty_salon_1', 'tpl_beauty_salon', 1,
   '{"statuses":[{"key":"booked","label":"Booked","kind":"active"},{"key":"done","label":"Done","kind":"completed"},{"key":"cancelled","label":"Cancelled","kind":"cancelled"}],"workingHours":{"mon":[{"start":"09:00","end":"18:00"}],"tue":[{"start":"09:00","end":"18:00"}],"wed":[{"start":"09:00","end":"18:00"}],"thu":[{"start":"09:00","end":"18:00"}],"fri":[{"start":"09:00","end":"18:00"}],"sat":[{"start":"10:00","end":"15:00"}],"sun":[]},"modules":{"vehicles":false}}'::jsonb,
   now()),
  ('tplv_auto_service_1', 'tpl_auto_service', 1,
   '{"statuses":[{"key":"booked","label":"Booked","kind":"active"},{"key":"done","label":"Done","kind":"completed"},{"key":"cancelled","label":"Cancelled","kind":"cancelled"}],"workingHours":{"mon":[{"start":"08:00","end":"17:00"}],"tue":[{"start":"08:00","end":"17:00"}],"wed":[{"start":"08:00","end":"17:00"}],"thu":[{"start":"08:00","end":"17:00"}],"fri":[{"start":"08:00","end":"17:00"}],"sat":[{"start":"09:00","end":"13:00"}],"sun":[]},"modules":{"vehicles":true}}'::jsonb,
   now())
ON CONFLICT ("templateId", version) DO NOTHING;

-- Module defaults per template: every working module on; vehicles follows the
-- industry template (the same values Task 5 seeded into BusinessModule).
INSERT INTO "CrmTemplateModule" ("templateId", "moduleKey", enabled, "createdAt")
SELECT t.id, m.key,
  CASE WHEN m.key = 'vehicles' THEN t."industryKey" = 'auto_service' ELSE true END,
  now()
FROM (VALUES ('tpl_beauty_salon', 'beauty_salon'), ('tpl_auto_service', 'auto_service')) AS t(id, "industryKey")
CROSS JOIN "CrmModule" m
ON CONFLICT ("templateId", "moduleKey") DO NOTHING;
