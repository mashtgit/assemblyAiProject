// Cartesia TTS adapter — STUB (not implemented).
// Throws on open. Used only as a placeholder in the registry.
// When Cartesia TTS becomes available, replace this with a real implementation.

import type { TtsProvider } from "../../../catalog.js";
import { TTS_MODELS, getVoices, defaultVoice, type VoiceInfo } from "../../../catalog.js";
import type { TtsAdapter, TtsCapabilities, TtsOpenOpts, TtsProviderParams, TtsSession } from "../../../../voice/tts/shared/contract.js";
import type { CartesiaTtsParams } from "./params.js";

const capabilities: TtsCapabilities = {
  provider: "cartesia",
  implemented: false,
  languageMode: "param",
  models: TTS_MODELS.cartesia,
  voices: getVoices("cartesia"),
  canSpeak: () => false,
  defaultVoice: () => "",
};

export const cartesiaTtsAdapter: TtsAdapter = {
  capabilities,
  async open(_opts: TtsOpenOpts): Promise<TtsSession> {
    throw new Error("Cartesia TTS is not implemented");
  },
};

// No re-exports — stub has no verify or real implementation
export type { CartesiaTtsParams } from "./params.js";