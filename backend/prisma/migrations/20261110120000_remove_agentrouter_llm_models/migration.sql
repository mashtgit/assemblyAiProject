-- AgentRouter custom LLM models cannot drive the AssemblyAI Voice Agent
-- (only OpenAI-compatible providers work; AgentRouter needs a different
-- integration), so drop them. Match the HOST only — an unrelated domain with
-- "agentrouter" in its path is not ours to delete.
-- Agent.externalLlmModelId is ON DELETE SET NULL; before that, take the
-- affected agents off the air (status = draft) and switch them to the managed
-- model — an active agent on a removed model answers calls mute.
UPDATE "Agent" a
SET "llmMode" = 'managed', "status" = 'draft'
FROM "ExternalLlmModel" m
WHERE a."externalLlmModelId" = m."id"
  AND split_part(split_part(m."baseUrl", '://', 2), '/', 1) ILIKE '%agentrouter%';

DELETE FROM "ExternalLlmModel"
WHERE split_part(split_part("baseUrl", '://', 2), '/', 1) ILIKE '%agentrouter%';
