/*
  Warnings:

  - You are about to drop the `TreatmentRecord` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "TreatmentRecord" DROP CONSTRAINT "TreatmentRecord_businessId_appointmentId_fkey";

-- DropForeignKey
ALTER TABLE "TreatmentRecord" DROP CONSTRAINT "TreatmentRecord_businessId_contactId_fkey";

-- DropForeignKey
ALTER TABLE "TreatmentRecord" DROP CONSTRAINT "TreatmentRecord_businessId_employeeId_fkey";

-- DropForeignKey
ALTER TABLE "TreatmentRecord" DROP CONSTRAINT "TreatmentRecord_businessId_fkey";

-- DropForeignKey
ALTER TABLE "TreatmentRecord" DROP CONSTRAINT "TreatmentRecord_businessId_serviceId_fkey";

-- DropTable
DROP TABLE "TreatmentRecord";
