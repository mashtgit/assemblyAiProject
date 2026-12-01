// AAI TTS-1 params — only fields the adapter passes to the provider.
// All values come from TtsConfig.params + resolved voice/language.
// Read from `TtsConfig.params` with defaults; validated per adapter (this
// pipeline never reads Gemini keys/params, and vice versa).

import { AAI_TTS_LANGUAGES, defaultVoice, isAaiTtsLanguage, normalizeVoice } from "../../../catalog.js";
import type { TtsProviderParams } from "../../shared/contract.js";

/** AssemblyAI TTS-1 speaks exactly these six languages. */
export const AAI_TTS_1_LANGUAGES = AAI_TTS_LANGUAGES;

export type AaiTtsParams = {
  /** AssemblyAI TTS WebSocket host (e.g., "tts.us.assemblyai.com") */
  host: string;
  /** Voice ID (e.g., "aai-alba") — already normalized */
  voice: string;
  /** Language code (e.g., "en") — one of AAI_TTS_1_LANGUAGES; pinned per WS session */
  language: string;
  /** Audio encoding; always "pcm_mulaw" for Twilio */
  encoding?: "pcm_mulaw";
  /** Sample rate; always 8000 for Twilio */
  sampleRate?: 8000;
  /** Request word boundaries */
  wordBoundaries?: boolean;
  /** AssemblyAI key (global `config.assemblyAiApiKey`); never a Gemini key. */
  apiKey?: string;
  /** Alias for `host` (`config.aaiTtsHost`). */
  aaiTtsHost?: string;
};

export const AAI_TTS_DEFAULT_HOST = "streaming.assemblyai.com";

// Full AAI language names are accepted for backward compatibility; normalized to the six codes.
const LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  english: "en", spanish: "es", german: "de", french: "fr", italian: "it", portuguese: "pt",
};

/** Validate + normalize a language to one of the six AAI TTS-1 codes. */
export function aaiLanguageCode(language: string): string {
  const lower = language.trim().toLowerCase();
  const code = LANGUAGE_NAME_TO_CODE[lower] ?? lower;
  if (!isAaiTtsLanguage(code)) {
    throw new Error(
      `assemblyai-tts-1: invalid params.language "${language}"; expected one of ${AAI_TTS_LANGUAGES.join(", ")}`,
    );
  }
  return code;
}

function optionalString(params: TtsProviderParams, key: string): string | undefined {
  const v = params[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new Error(`assemblyai-tts-1: params.${key} must be a string`);
  return v;
}

/**
 * Read `TtsConfig.params` for AAI TTS-1 with defaults; validate this adapter's
 * own params only. Throws on invalid `voice`/`language`/host/key shapes.
 */
export function parseAaiParams(
  params: TtsProviderParams = {},
  defaults: { voice?: string | null; language?: string | null; host?: string; apiKey?: string } = {},
): AaiTtsParams {
  // language: default from resolved caller value, overridable by params.language; six codes only.
  const languageRaw = optionalString(params, "language") ?? defaults.language ?? "en";
  aaiLanguageCode(languageRaw); // validate against the six; caller value passed through unchanged

  // voice: params.voice wins, else resolved caller voice, else language-native default; normalized.
  const voiceRaw = optionalString(params, "voice") ?? defaults.voice ?? "";
  let voice: string;
  if (voiceRaw.trim()) {
    const normalized = normalizeVoice("assemblyai", voiceRaw.trim());
    if (!normalized) {
      throw new Error(`assemblyai-tts-1: invalid params.voice "${voiceRaw}"; not a known AssemblyAI voice`);
    }
    voice = normalized;
  } else {
    voice = defaultVoice("assemblyai", aaiLanguageCode(languageRaw));
  }

  const hostRaw = optionalString(params, "host") ?? optionalString(params, "aaiTtsHost") ?? defaults.host ?? AAI_TTS_DEFAULT_HOST;
  if (!hostRaw.trim()) throw new Error("assemblyai-tts-1: params.host must not be empty");
  const host = hostRaw.trim().replace(/^wss?:\/\//, "").replace(/\/+$/, "");

  // AssemblyAI key is global (`config.assemblyAiApiKey`); callers inject it.
  // This pipeline NEVER reads Gemini keys, and Gemini never reads this key.
  const apiKey = optionalString(params, "apiKey") ?? defaults.apiKey ?? "";
  const wordBoundaries = params.wordBoundaries === undefined ? true : Boolean(params.wordBoundaries);

  return { host, voice, language: languageRaw, encoding: "pcm_mulaw", sampleRate: 8000, wordBoundaries, apiKey, aaiTtsHost: host };
}
