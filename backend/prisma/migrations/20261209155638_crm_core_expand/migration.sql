-- AlterTable
ALTER TABLE "Call" ADD COLUMN     "businessId" TEXT;

-- CreateTable
CREATE TABLE "ServiceCategory" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Specialization" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Specialization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffSpecialization" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "specializationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffSpecialization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppointmentStatus" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "isFinal" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppointmentStatus_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServiceCategory_businessId_idx" ON "ServiceCategory"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceCategory_businessId_key_key" ON "ServiceCategory"("businessId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceCategory_businessId_id_key" ON "ServiceCategory"("businessId", "id");

-- CreateIndex
CREATE INDEX "Specialization_businessId_idx" ON "Specialization"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "Specialization_businessId_key_key" ON "Specialization"("businessId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Specialization_businessId_id_key" ON "Specialization"("businessId", "id");

-- CreateIndex
CREATE INDEX "StaffSpecialization_employeeId_idx" ON "StaffSpecialization"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "StaffSpecialization_businessId_employeeId_specializationId_key" ON "StaffSpecialization"("businessId", "employeeId", "specializationId");

-- CreateIndex
CREATE INDEX "AppointmentStatus_businessId_idx" ON "AppointmentStatus"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "AppointmentStatus_businessId_key_key" ON "AppointmentStatus"("businessId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "AppointmentStatus_businessId_id_key" ON "AppointmentStatus"("businessId", "id");

-- CreateIndex
CREATE INDEX "Call_businessId_idx" ON "Call"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_businessId_id_key" ON "Employee"("businessId", "id");

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceCategory" ADD CONSTRAINT "ServiceCategory_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Specialization" ADD CONSTRAINT "Specialization_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffSpecialization" ADD CONSTRAINT "StaffSpecialization_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffSpecialization" ADD CONSTRAINT "StaffSpecialization_businessId_employeeId_fkey" FOREIGN KEY ("businessId", "employeeId") REFERENCES "Employee"("businessId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffSpecialization" ADD CONSTRAINT "StaffSpecialization_businessId_specializationId_fkey" FOREIGN KEY ("businessId", "specializationId") REFERENCES "Specialization"("businessId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentStatus" ADD CONSTRAINT "AppointmentStatus_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
