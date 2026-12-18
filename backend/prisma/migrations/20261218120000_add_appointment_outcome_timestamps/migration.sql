-- When the booking was cancelled / when the visit was completed.
-- Nullable: existing rows and active appointments simply have neither.
ALTER TABLE "Appointment" ADD COLUMN "cancelledAt" TIMESTAMP(3);
ALTER TABLE "Appointment" ADD COLUMN "completedAt" TIMESTAMP(3);
