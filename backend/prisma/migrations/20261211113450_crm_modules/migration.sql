-- AlterTable
ALTER TABLE "Business" ADD COLUMN     "planId" TEXT;

-- CreateTable
CREATE TABLE "Industry" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Industry_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "CrmModule" (
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmModule_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "IndustryModule" (
    "industryKey" TEXT NOT NULL,
    "moduleKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IndustryModule_pkey" PRIMARY KEY ("industryKey","moduleKey")
);

-- CreateTable
CREATE TABLE "CrmPlan" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmPlan_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "PlanModule" (
    "planKey" TEXT NOT NULL,
    "moduleKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanModule_pkey" PRIMARY KEY ("planKey","moduleKey")
);

-- CreateTable
CREATE TABLE "BusinessModule" (
    "businessId" TEXT NOT NULL,
    "moduleKey" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BusinessModule_pkey" PRIMARY KEY ("businessId","moduleKey")
);

-- CreateIndex
CREATE INDEX "BusinessModule_businessId_idx" ON "BusinessModule"("businessId");

-- CreateIndex
CREATE INDEX "Business_planId_idx" ON "Business"("planId");

-- AddForeignKey
ALTER TABLE "Business" ADD CONSTRAINT "Business_planId_fkey" FOREIGN KEY ("planId") REFERENCES "CrmPlan"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IndustryModule" ADD CONSTRAINT "IndustryModule_industryKey_fkey" FOREIGN KEY ("industryKey") REFERENCES "Industry"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IndustryModule" ADD CONSTRAINT "IndustryModule_moduleKey_fkey" FOREIGN KEY ("moduleKey") REFERENCES "CrmModule"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanModule" ADD CONSTRAINT "PlanModule_planKey_fkey" FOREIGN KEY ("planKey") REFERENCES "CrmPlan"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanModule" ADD CONSTRAINT "PlanModule_moduleKey_fkey" FOREIGN KEY ("moduleKey") REFERENCES "CrmModule"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessModule" ADD CONSTRAINT "BusinessModule_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessModule" ADD CONSTRAINT "BusinessModule_moduleKey_fkey" FOREIGN KEY ("moduleKey") REFERENCES "CrmModule"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seeds (Task 5): industries, module registry, compatibility, the one default plan.
INSERT INTO "Industry" (key, name, "createdAt") VALUES
  ('beauty_salon', 'Beauty Salon', now()),
  ('auto_service', 'Auto Service', now())
ON CONFLICT (key) DO NOTHING;

INSERT INTO "CrmModule" (key, label, "sortOrder", "createdAt") VALUES
  ('contacts', 'Contacts', 0, now()),
  ('staff', 'Staff', 1, now()),
  ('services', 'Services', 2, now()),
  ('appointments', 'Appointments', 3, now()),
  ('journal', 'Journal', 4, now()),
  ('vehicles', 'Vehicles', 5, now())
ON CONFLICT (key) DO NOTHING;

-- Compatibility: every working module works in both industries today.
INSERT INTO "IndustryModule" ("industryKey", "moduleKey", "createdAt")
SELECT i.key, m.key, now()
FROM "Industry" i CROSS JOIN "CrmModule" m
ON CONFLICT ("industryKey", "moduleKey") DO NOTHING;

INSERT INTO "CrmPlan" (key, name, "createdAt") VALUES ('default', 'Default', now())
ON CONFLICT (key) DO NOTHING;

INSERT INTO "PlanModule" ("planKey", "moduleKey", "createdAt")
SELECT 'default', m.key, now()
FROM "CrmModule" m
ON CONFLICT ("planKey", "moduleKey") DO NOTHING;

-- Backfill: every existing business joins the default plan.
UPDATE "Business" SET "planId" = 'default' WHERE "planId" IS NULL;

-- Backfill BusinessModule: config.modules.vehicles when present, else the
-- industry default; every other working module is on (it works today).
INSERT INTO "BusinessModule" ("businessId", "moduleKey", enabled, "createdAt", "updatedAt")
SELECT b.id, m.key,
  CASE WHEN m.key = 'vehicles'
    THEN COALESCE((b.config -> 'modules' ->> 'vehicles')::boolean, b.industry = 'auto_service')
    ELSE true END,
  now(), now()
FROM "Business" b CROSS JOIN "CrmModule" m
ON CONFLICT ("businessId", "moduleKey") DO NOTHING;
