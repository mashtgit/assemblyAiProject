// TTS Adapter Registry — central access to all pipeline adapters.

import type { TtsProvider } from "../catalog.js";
import type { TtsAdapter } from "./shared/contract.js";
import { assemblyaiTts1Adapter } from "./pipelines/assemblyai-tts-1/index.js";
import { geminiTtsAdapter } from "./pipelines/gemini-tts/index.js";
import { grokTtsAdapter } from "./pipelines/grok-tts/index.js";
import { cartesiaTtsAdapter } from "./pipelines/cartesia-tts/index.js";

export {
  assemblyaiTts1Adapter,
  geminiTtsAdapter,
  grokTtsAdapter,
  cartesiaTtsAdapter,
};

/** Get the adapter for a specific provider. */
export function getAdapter(provider: TtsProvider): TtsAdapter {
  switch (provider) {
    case "assemblyai":
      return assemblyaiTts1Adapter;
    case "gemini":
      return geminiTtsAdapter;
    case "grok":
      return grokTtsAdapter;
    case "cartesia":
      return cartesiaTtsAdapter;
  }
}

/** All registered adapters in order (assemblyai, gemini, grok, cartesia). */
export function listAdapters(): TtsAdapter[] {
  return [assemblyaiTts1Adapter, geminiTtsAdapter, grokTtsAdapter, cartesiaTtsAdapter];
}