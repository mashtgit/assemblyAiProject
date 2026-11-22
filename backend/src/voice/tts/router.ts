import { TTS_MODELS, isAaiTtsLanguage, type TtsProvider } from "../catalog.js";

export type TtsCandidate = {
  provider: TtsProvider;
  modelId: string;
  language: string;
  warning?: string;
};

type TtsRouteOptions = {
  provider: TtsProvider;
  modelId: string;
  language: string;
  geminiAvailable: boolean;
  excludedProviders?: TtsProvider[];
};

// Ordered open-time candidates. Runtime session management remains in the
// bridge, so providers never interleave audio within one sentence.
export function ttsCandidates(opts: TtsRouteOptions): TtsCandidate[] {
  const aai = (language: string): TtsCandidate => ({
    provider: "assemblyai",
    modelId: TTS_MODELS.assemblyai[0],
    language,
  });
  const gemini = (modelId = TTS_MODELS.gemini[0]): TtsCandidate => ({
    provider: "gemini",
    modelId,
    language: opts.language,
  });

  let candidates: TtsCandidate[];
  if (opts.provider === "gemini") {
    candidates = isAaiTtsLanguage(opts.language)
      ? [gemini(opts.modelId), aai(opts.language)]
      : [gemini(opts.modelId)];
  } else if (isAaiTtsLanguage(opts.language)) {
    candidates = opts.geminiAvailable
      ? [aai(opts.language), gemini()]
      : [aai(opts.language)];
  } else if (opts.geminiAvailable) {
    candidates = [gemini()];
  } else {
    candidates = [{
      ...aai("en"),
      warning: `AssemblyAI TTS does not support ${opts.language}; using English`,
    }];
  }

  const excluded = new Set(opts.excludedProviders ?? []);
  const available = candidates.filter((candidate) => !excluded.has(candidate.provider));
  if (available.length) return available;
  return [{ ...aai("en"), warning: "All TTS providers failed; using English AssemblyAI" }];
}
