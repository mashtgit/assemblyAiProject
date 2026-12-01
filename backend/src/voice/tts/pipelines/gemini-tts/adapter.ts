// Gemini TTS adapter — wraps openGeminiTts to match TtsAdapter contract.

import type { TtsProvider } from "../../../catalog.js";
import { TTS_MODELS, getVoices, defaultVoice, type VoiceInfo } from "../../../catalog.js";
import { openGeminiTts, type GeminiTtsOpts, type GeminiTts } from "./geminiTts.js";
import type { TtsAdapter, TtsCapabilities, TtsOpenOpts, TtsProviderParams, TtsSession } from "../../../../voice/tts/shared/contract.js";
import { parseGeminiParams, type GeminiTtsParams } from "./params.js";
import { geminiStreamError, type GeminiTtsError } from "./geminiTts.js";

// Map + validate `TtsConfig.params`; returns fields for openGeminiTts. Pure; no env reads.
function mapParams(params: TtsProviderParams, opts: TtsOpenOpts): Partial<GeminiTtsOpts> & Pick<GeminiTtsOpts, "model" | "voice"> {
  const p = parseGeminiParams(params, { model: opts.modelId, voice: opts.voice });
  const out = {
    model: p.model,
    voice: p.voice,
    location: p.location,
    // Gemini key isolation: this pipeline reads only its own key material (GEMINI_PLATFORM_API /
    // credentials / apiKey); never AssemblyAI keys. NOT hardcoded.
    ...(p.credentials ? { credentials: { client_email: p.credentials.client_email, private_key: p.credentials.private_key } } : {}),
    ...(p.projectId ? { projectId: p.projectId } : {}),
    ...(p.apiKey ? { apiKey: p.apiKey } : {}),
    ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
    ...(p.voiceConfig !== undefined ? { voiceConfig: p.voiceConfig } : {}),
    ...(p.languageCode ? { languageCode: p.languageCode } : {}),
    ...(p.speechMetadata !== undefined ? { speechMetadata: p.speechMetadata } : {}),
    responseModalities: p.responseModalities,
    audioMimeType: p.audioMimeType,
  };
  return out;
}

const capabilities: TtsCapabilities = {
  provider: "gemini",
  implemented: true,
  languageMode: "auto",
  models: TTS_MODELS.gemini,
  voices: getVoices("gemini"),
  canSpeak: () => true, // Gemini code-switches natively
  defaultVoice: (code: string) => defaultVoice("gemini", code),
};

function adaptSession(gemini: GeminiTts): TtsSession {
  return {
    speak(text: string) { gemini.speak(text); },
    whenIdle() { return gemini.whenIdle(); },
    cancel() { gemini.cancel(); },
    close() { gemini.close(); },
  };
}

export const geminiTtsAdapter: TtsAdapter = {
  capabilities,
  async open(opts: TtsOpenOpts): Promise<TtsSession> {
    // Per-pipeline params from `TtsConfig.params`; defaults preserve current Gemini request shape.
    // `model` default `opts.modelId`; `voice` default "Kore"; `location` default "global";
    // `responseModalities` `["AUDIO"]`; `AUDIO_MULAW`. Never cross-reads AssemblyAI keys.
    const p = mapParams(opts.params, opts);
    const geminiOpts: GeminiTtsOpts = {
      ...p,
      onAudio: opts.onAudio,
      onError: opts.onError,
      onRetry: opts.onRetry,
    };
    const session = openGeminiTts(geminiOpts);
    return adaptSession(session);
  },
};

// Re-export for verify.ts and consumers
export { openGeminiTts, geminiStreamError } from "./geminiTts.js";
export { parseGeminiParams } from "./params.js";
export type { GeminiTtsParams } from "./params.js";
export type { GeminiTtsError, GeminiTtsOpts } from "./geminiTts.js";
