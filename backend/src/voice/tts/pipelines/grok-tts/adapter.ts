// Grok TTS adapter — STUB (not implemented).
// Throws on open. Used only as a placeholder in the registry.
// When Grok TTS becomes available, replace this with a real implementation.

import type { TtsProvider } from "../../../catalog.js";
import { TTS_MODELS, getVoices, defaultVoice, type VoiceInfo } from "../../../catalog.js";
import type { TtsAdapter, TtsCapabilities, TtsOpenOpts, TtsProviderParams, TtsSession } from "../../../../voice/tts/shared/contract.js";
import type { GrokTtsParams } from "./params.js";

const capabilities: TtsCapabilities = {
  provider: "grok",
  implemented: false,
  languageMode: "param",
  models: TTS_MODELS.grok,
  voices: getVoices("grok"),
  canSpeak: () => false,
  defaultVoice: () => "",
};

export const grokTtsAdapter: TtsAdapter = {
  capabilities,
  async open(_opts: TtsOpenOpts): Promise<TtsSession> {
    throw new Error("Grok TTS is not implemented");
  },
};

// No re-exports — stub has no verify or real implementation
export type { GrokTtsParams } from "./params.js";