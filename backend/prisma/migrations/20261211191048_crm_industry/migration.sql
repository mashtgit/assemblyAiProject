-- CreateTable
CREATE TABLE "TreatmentRecord" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "appointmentId" TEXT,
    "employeeId" TEXT,
    "serviceId" TEXT,
    "notes" TEXT,
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TreatmentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepairOrder" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "appointmentId" TEXT,
    "number" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "complaint" TEXT,
    "workSummary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepairOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TreatmentRecord_businessId_idx" ON "TreatmentRecord"("businessId");

-- CreateIndex
CREATE INDEX "TreatmentRecord_contactId_idx" ON "TreatmentRecord"("contactId");

-- CreateIndex
CREATE INDEX "RepairOrder_businessId_idx" ON "RepairOrder"("businessId");

-- CreateIndex
CREATE INDEX "RepairOrder_contactId_idx" ON "RepairOrder"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX "RepairOrder_businessId_number_key" ON "RepairOrder"("businessId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_businessId_id_key" ON "Contact"("businessId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Service_businessId_id_key" ON "Service"("businessId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Vehicle_businessId_id_key" ON "Vehicle"("businessId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Appointment_businessId_id_key" ON "Appointment"("businessId", "id");

-- AddForeignKey
ALTER TABLE "TreatmentRecord" ADD CONSTRAINT "TreatmentRecord_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TreatmentRecord" ADD CONSTRAINT "TreatmentRecord_businessId_contactId_fkey" FOREIGN KEY ("businessId", "contactId") REFERENCES "Contact"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TreatmentRecord" ADD CONSTRAINT "TreatmentRecord_businessId_appointmentId_fkey" FOREIGN KEY ("businessId", "appointmentId") REFERENCES "Appointment"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TreatmentRecord" ADD CONSTRAINT "TreatmentRecord_businessId_employeeId_fkey" FOREIGN KEY ("businessId", "employeeId") REFERENCES "Employee"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TreatmentRecord" ADD CONSTRAINT "TreatmentRecord_businessId_serviceId_fkey" FOREIGN KEY ("businessId", "serviceId") REFERENCES "Service"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairOrder" ADD CONSTRAINT "RepairOrder_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairOrder" ADD CONSTRAINT "RepairOrder_businessId_contactId_fkey" FOREIGN KEY ("businessId", "contactId") REFERENCES "Contact"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairOrder" ADD CONSTRAINT "RepairOrder_businessId_vehicleId_fkey" FOREIGN KEY ("businessId", "vehicleId") REFERENCES "Vehicle"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairOrder" ADD CONSTRAINT "RepairOrder_businessId_appointmentId_fkey" FOREIGN KEY ("businessId", "appointmentId") REFERENCES "Appointment"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seeds (Task 7): industry extension modules join the registry.
INSERT INTO "CrmModule" (key, label, "sortOrder", "createdAt") VALUES
  ('treatments', 'Treatments', 6, now()),
  ('repair_orders', 'Repair Orders', 7, now())
ON CONFLICT (key) DO NOTHING;

-- Compatibility: treatments is beauty-only, repair_orders is auto-only.
INSERT INTO "IndustryModule" ("industryKey", "moduleKey", "createdAt") VALUES
  ('beauty_salon', 'treatments', now()),
  ('auto_service', 'repair_orders', now())
ON CONFLICT ("industryKey", "moduleKey") DO NOTHING;

-- Entitlement: the default plan includes both extensions (compatibility gates them).
INSERT INTO "PlanModule" ("planKey", "moduleKey", "createdAt") VALUES
  ('default', 'treatments', now()),
  ('default', 'repair_orders', now())
ON CONFLICT ("planKey", "moduleKey") DO NOTHING;

-- Activation backfill: each existing business gets its own industry's extension on.
INSERT INTO "BusinessModule" ("businessId", "moduleKey", enabled, "createdAt", "updatedAt")
SELECT b.id, m.key, (b.industry = CASE m.key WHEN 'treatments' THEN 'beauty_salon' ELSE 'auto_service' END), now(), now()
FROM "Business" b
CROSS JOIN (VALUES ('treatments'), ('repair_orders')) AS m(key)
ON CONFLICT ("businessId", "moduleKey") DO NOTHING;

-- Template defaults: only the industry's own extension (applyTemplate rejects
-- defaults that are incompatible with the business industry).
INSERT INTO "CrmTemplateModule" ("templateId", "moduleKey", enabled, "createdAt") VALUES
  ('tpl_beauty_salon', 'treatments', true, now()),
  ('tpl_auto_service', 'repair_orders', true, now())
ON CONFLICT ("templateId", "moduleKey") DO NOTHING;
