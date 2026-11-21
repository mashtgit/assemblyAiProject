// Which runtime serves this agent. VOICE_ENGINE=legacy is the global rollback;
// otherwise the per-agent field decides (new agents are created with "byo").
export function agentVoiceEngine(
  config: { voiceEngine: "legacy" | "byo" },
  agent: { voiceEngine: string } | null | undefined,
): "legacy" | "byo" {
  if (config.voiceEngine === "legacy") return "legacy";
  return agent?.voiceEngine === "byo" ? "byo" : "legacy";
}
