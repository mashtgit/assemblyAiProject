// Curated AssemblyAI LLM Gateway whitelist — mirrors the GatewayLlmModel seed.
// Entries are checked for tools/tool_choice support (verified via GET /v1/models);
// NOTE: Gateway `stream` is documented as OpenAI-models-only, while Voice Agent
// BYO LLM wants streamed completions — non-OpenAI entries are offered but not
// streaming-guaranteed. Publish-time `verifyGatewayLlmAccess` (voice/llm/verify.ts)
// probes actual usability so a dead model fails loudly instead of muting the agent.
// modelId is the official Gateway ID and is case-sensitive (e.g. "qwen3-32B").
// ponytail: static fallback so validation works even if the DB table is not yet migrated.

export type GatewayLlmEntry = { modelId: string; name: string; creator: string };

export const GATEWAY_LLM_MODELS: GatewayLlmEntry[] = [
  { modelId: "claude-sonnet-4-6", name: "Sonnet 4.6", creator: "Claude" },
  { modelId: "claude-sonnet-5", name: "Sonnet 5", creator: "Claude" },
  { modelId: "claude-haiku-4-5-20251001", name: "Haiku 4.5", creator: "Claude" },
  { modelId: "gpt-5-mini", name: "GPT-5 mini", creator: "Open AI" },
  { modelId: "gpt-5.2", name: "GPT-5.2", creator: "Open AI" },
  { modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro", creator: "Google" },
  { modelId: "gemini-2.5-flash", name: "Gemini 2.5 Flash", creator: "Google" },
  { modelId: "gemini-3.6-flash", name: "Gemini 3.6 Flash", creator: "Google" },
  { modelId: "qwen3-32B", name: "Qwen3 32B", creator: "Qwen" },
  { modelId: "qwen3-next-80b-a3b", name: "Qwen3 Next 80B", creator: "Qwen" },
];

export function isAllowedGatewayModelId(modelId: string): boolean {
  return GATEWAY_LLM_MODELS.some((m) => m.modelId === modelId);
}
