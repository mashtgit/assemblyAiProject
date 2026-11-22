-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "fallbackModelIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "circuitBreaker" BOOLEAN NOT NULL DEFAULT false;
