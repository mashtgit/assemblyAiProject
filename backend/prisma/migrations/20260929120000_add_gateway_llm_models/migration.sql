-- CreateTable: curated AssemblyAI LLM Gateway whitelist (stream + tools + tool_choice).
-- Seeded with 10 models; Inbound dropdown reads ONLY this table.
CREATE TABLE "GatewayLlmModel" (
    "id" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "creator" TEXT NOT NULL,
    "toolUse" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GatewayLlmModel_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GatewayLlmModel_modelId_key" ON "GatewayLlmModel"("modelId");

INSERT INTO "GatewayLlmModel" ("id", "modelId", "name", "creator", "toolUse", "createdAt", "updatedAt") VALUES
  ('gw_llm_sonnet46', 'claude-sonnet-4-6', 'Sonnet 4.6', 'Claude', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_sonnet5', 'claude-sonnet-5', 'Sonnet 5', 'Claude', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_haiku45', 'claude-haiku-4-5-20251001', 'Haiku 4.5', 'Claude', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_gpt5mini', 'gpt-5-mini', 'GPT-5 mini', 'Open AI', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_gpt52', 'gpt-5.2', 'GPT-5.2', 'Open AI', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_gemini25pro', 'gemini-2.5-pro', 'Gemini 2.5 Pro', 'Google', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_gemini25flash', 'gemini-2.5-flash', 'Gemini 2.5 Flash', 'Google', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_gemini36flash', 'gemini-3.6-flash', 'Gemini 3.6 Flash', 'Google', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_qwen32b', 'qwen3-32B', 'Qwen3 32B', 'Qwen', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('gw_llm_qwennext80b', 'qwen3-next-80b-a3b', 'Qwen3 Next 80B', 'Qwen', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
