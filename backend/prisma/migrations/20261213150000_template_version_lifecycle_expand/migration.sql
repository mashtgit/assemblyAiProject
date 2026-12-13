-- Expand: version-scoped lifecycle and module defaults.
-- Lifecycle moves from CrmTemplate to CrmTemplateVersion; module defaults
-- become version-scoped while the legacy templateId column stays in place
-- until the contract migration.

ALTER TABLE "CrmTemplateVersion"
  ADD COLUMN "lifecycle" TEXT NOT NULL DEFAULT 'draft';

UPDATE "CrmTemplateVersion" v
SET "lifecycle" = t."lifecycle"
FROM "CrmTemplate" t
WHERE t."id" = v."templateId";

ALTER TABLE "CrmTemplateModule" ADD COLUMN "versionId" TEXT;

-- Existing template-scoped rows belong to the earliest version of their
-- template, which is the version customers were applying before this change.
UPDATE "CrmTemplateModule" m
SET "versionId" = v."id"
FROM "CrmTemplateVersion" v
WHERE v."templateId" = m."templateId"
  AND v."version" = (
    SELECT min(v2."version") FROM "CrmTemplateVersion" v2 WHERE v2."templateId" = m."templateId"
  );

-- Every other version of the same template keeps the same defaults, so
-- applying an older or newer version behaves exactly as it did when the
-- defaults were template-scoped.
INSERT INTO "CrmTemplateModule" ("templateId", "versionId", "moduleKey", "enabled", "createdAt")
SELECT m."templateId", v."id", m."moduleKey", m."enabled", now()
FROM "CrmTemplateModule" m
JOIN "CrmTemplateVersion" v ON v."templateId" = m."templateId"
WHERE v."id" <> m."versionId"
  AND NOT EXISTS (
    SELECT 1 FROM "CrmTemplateModule" e
    WHERE e."versionId" = v."id" AND e."moduleKey" = m."moduleKey"
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CrmTemplateModule" WHERE "versionId" IS NULL) THEN
    RAISE EXCEPTION 'CrmTemplateModule.versionId backfill incomplete';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT "versionId", "moduleKey"
      FROM "CrmTemplateModule"
      GROUP BY 1, 2
      HAVING count(*) > 1
    ) d
  ) THEN
    RAISE EXCEPTION 'duplicate CrmTemplateModule version/module pair';
  END IF;
END $$;

ALTER TABLE "CrmTemplateModule" ALTER COLUMN "versionId" SET NOT NULL;
ALTER TABLE "CrmTemplateModule" DROP CONSTRAINT "CrmTemplateModule_pkey";
ALTER TABLE "CrmTemplateModule"
  ADD CONSTRAINT "CrmTemplateModule_pkey" PRIMARY KEY ("versionId", "moduleKey");
ALTER TABLE "CrmTemplateModule"
  ADD CONSTRAINT "CrmTemplateModule_versionId_fkey"
  FOREIGN KEY ("versionId") REFERENCES "CrmTemplateVersion"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "CrmTemplateVersion_lifecycle_idx" ON "CrmTemplateVersion"("lifecycle");
