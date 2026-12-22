-- Vehicle fuel type (nullable: legacy rows have none).
ALTER TABLE "Vehicle" ADD COLUMN "fuel" TEXT;

