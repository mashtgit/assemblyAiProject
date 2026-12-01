// Gemini TTS adapter — wraps openGeminiTts to match TtsAdapter contract.

import type { TtsProvider } from "../../../catalog.js";
import { TTS_MODELS, getVoices, defaultVoice, type VoiceInfo } from "../../../catalog.js";
import { openGeminiTts, type GeminiTtsOpts, type GeminiTts } from "./geminiTts.js";
import type { TtsAdapter, TtsCapabilities, TtsOpenOpts, TtsProviderParams, TtsSession } from "../../../../voice/tts/shared/contract.js";
import type { GeminiTtsParams } from "./params.js";
import { geminiStreamError, type GeminiTtsError } from "./geminiTts.js";

function mapParams(params: TtsProviderParams): Partial<GeminiTtsOpts> {
  const out: Partial<GeminiTtsOpts> = {
    model: String(params.model ?? ""),
    voice: String(params.voice ?? ""),
  };
  if (params.credentials) out.credentials = params.credentials as { client_email: string; private_key: string };
  if (params.projectId) out.projectId = String(params.projectId);
  if (params.apiKey) out.apiKey = String(params.apiKey);
  if (params.location) out.location = String(params.location);
  if (params.baseUrl) out.baseUrl = String(params.baseUrl);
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
    const p = mapParams(opts.params);
    const geminiOpts: GeminiTtsOpts = {
      ...p,
      model: opts.modelId,
      voice: opts.voice,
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
export type { GeminiTtsError, GeminiTtsOpts } from "./geminiTts.js";