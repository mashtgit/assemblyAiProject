-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "keyterms" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "languageCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "ttsConfigId" TEXT,
ADD COLUMN     "voiceEngine" TEXT NOT NULL DEFAULT 'legacy',
ALTER COLUMN "voice" DROP NOT NULL,
ALTER COLUMN "voice" DROP DEFAULT,
ALTER COLUMN "llmMode" SET DEFAULT 'gateway';

-- CreateTable
CREATE TABLE "TtsConfig" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'custom',
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TtsConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TtsConfig_name_key" ON "TtsConfig"("name");

-- CreateIndex
CREATE INDEX "Agent_ttsConfigId_idx" ON "Agent"("ttsConfigId");

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_ttsConfigId_fkey" FOREIGN KEY ("ttsConfigId") REFERENCES "TtsConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed platform TTS registry (CallMax-owned; no tenant keys)
INSERT INTO "TtsConfig" ("id","type","name","provider","modelId","createdAt","updatedAt")
VALUES ('tts_default_aai','default','AssemblyAI TTS-1','assemblyai','assemblyai-tts-1',now(),now()),
       ('tts_platform_gemini','custom','Gemini TTS (CallMax)','gemini','gemini-3.8-flash-tts',now(),now())
ON CONFLICT ("id") DO NOTHING;

-- managed LLM no longer exists: platform default is Gateway gemini-3.6-flash
UPDATE "Agent"
SET "llmMode" = 'gateway',
    "llmGatewayModelId" = COALESCE("llmGatewayModelId", 'gemini-3.6-flash')
WHERE "llmMode" = 'managed';
