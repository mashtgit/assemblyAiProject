-- Drop legacy AssemblyAI Voice Agent deployment link and per-agent engine switch.
DROP INDEX IF EXISTS "Agent_assemblyAgentId_key";
ALTER TABLE "Agent" DROP COLUMN IF EXISTS "assemblyAgentId", DROP COLUMN IF EXISTS "voiceEngine";
