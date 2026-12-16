-- Safety copy of TreatmentRecord before 20261216090335_remove_treatments_table
-- drops it (data-loss guard for environments where the table still has rows).
-- Runs first: folder name sorts before the drop migration.
-- Deterministic: the backup table always exists afterwards (empty where the
-- source table was already gone), so shadow-replay drift detection stays clean.
CREATE TABLE IF NOT EXISTS "TreatmentRecord_backup_20261216" (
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

    CONSTRAINT "TreatmentRecord_backup_20261216_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'TreatmentRecord'
  ) THEN
    EXECUTE 'INSERT INTO "TreatmentRecord_backup_20261216" ("id", "businessId", "contactId", "appointmentId", "employeeId", "serviceId", "notes", "performedAt", "createdAt", "updatedAt") SELECT "id", "businessId", "contactId", "appointmentId", "employeeId", "serviceId", "notes", "performedAt", "createdAt", "updatedAt" FROM "TreatmentRecord"';
  END IF;
END $$;
