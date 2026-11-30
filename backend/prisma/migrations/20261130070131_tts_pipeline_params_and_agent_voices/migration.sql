-- TTS pipeline separation: per-provider params, cross-provider fallback switch,
-- per-agent voice map keyed by TtsConfig.id | "default". Agent.voice stays (legacy until Task 8).

-- AlterTable
ALTER TABLE "TtsConfig"
  ADD COLUMN "params" JSONB,
  ADD COLUMN "allowCrossProviderFallback" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "fallbackPipelineId" TEXT;

-- AlterTable
ALTER TABLE "Agent"
  ADD COLUMN "ttsVoices" JSONB NOT NULL DEFAULT '{}';

-- Backfill: legacy Agent.voice becomes the voice for the agent's current pipeline.
UPDATE "Agent"
SET "ttsVoices" = jsonb_build_object(COALESCE("ttsConfigId", 'default'), "voice")
WHERE "voice" IS NOT NULL;
