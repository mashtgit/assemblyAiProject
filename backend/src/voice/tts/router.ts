import type { TtsProvider } from "../catalog.js";

export type TtsCandidate = {
  provider: TtsProvider;
  modelId: string;
  language: string;
  warning?: string;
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
