import type { TtsProvider } from "../catalog.js";
import type { PipelineId } from "./shared/contract.js";

export type TtsCandidate = {
  provider: TtsProvider;
  modelId: string;
  language: string;
  warning?: string;
  // Optional explicit pipeline id; otherwise the agent's ttsConfigId is used.
  pipelineId?: PipelineId;
  // Per-pipeline provider params from TtsConfig.params.
  params?: Record<string, unknown>;
};

export type TtsRouteOptions = {
  provider: TtsProvider;
  modelId: string;
  language: string;
  // Default false: selected pipeline only, no implicit cross-provider fallback.
  allowCrossProviderFallback?: boolean;
  // Explicit fallback (resolved by caller from fallbackPipelineId); only
  // appended when allowCrossProviderFallback is true.
  fallback?: TtsCandidate | null;
};

// Ordered open-time candidates. Runtime session management remains in the
// bridge, so providers never interleave audio within one sentence.
export function ttsCandidates(opts: TtsRouteOptions): TtsCandidate[] {
  const selected: TtsCandidate = { provider: opts.provider, modelId: opts.modelId, language: opts.language };
  if (opts.allowCrossProviderFallback && opts.fallback) return [selected, opts.fallback];
  return [selected];
}

// Pipeline id for per-pipeline voice: candidate.pipelineId (explicit, e.g.
// fallback pipeline) ?? selected pipeline ?? agent.ttsConfigId ?? "default".
// Only known providers resolve to a real pipeline; anything else is "default".
const KNOWN_PROVIDERS: readonly TtsProvider[] = ["assemblyai", "gemini", "grok", "cartesia"];

export function pipelineIdFor(
  candidate: TtsCandidate,
  agent?: { ttsConfigId?: string | null },
  selectedPipelineId?: PipelineId,
): PipelineId {
  const known = (KNOWN_PROVIDERS as readonly string[]).includes(candidate.provider);
  if (!known) return "default";
  return candidate.pipelineId ?? selectedPipelineId ?? agent?.ttsConfigId ?? "default";
}
