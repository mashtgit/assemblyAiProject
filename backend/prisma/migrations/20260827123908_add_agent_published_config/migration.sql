-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "publishedAt" TIMESTAMP(3),
ADD COLUMN     "publishedConfig" JSONB;
