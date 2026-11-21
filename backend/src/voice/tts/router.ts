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

  if (opts.provider === "gemini") {
    return isAaiTtsLanguage(opts.language)
      ? [gemini(opts.modelId), aai(opts.language)]
      : [gemini(opts.modelId)];
  }
  if (isAaiTtsLanguage(opts.language)) {
    return opts.geminiAvailable
      ? [aai(opts.language), gemini()]
      : [aai(opts.language)];
  }
  if (opts.geminiAvailable) return [gemini()];
  return [{
    ...aai("en"),
    warning: `AssemblyAI TTS does not support ${opts.language}; using English`,
  }];
}
