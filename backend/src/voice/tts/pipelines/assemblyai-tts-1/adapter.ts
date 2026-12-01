// AssemblyAI TTS adapter — wraps openAaiTts to match TtsAdapter contract.

import type { TtsProvider } from "../../../catalog.js";
import { TTS_MODELS, getVoices, defaultVoice, isAaiTtsLanguage, normalizeVoice, type VoiceInfo } from "../../../catalog.js";
import { openAaiTts, type AaiTtsOpts, type TtsWord } from "./aaiTts.js";
import type { TtsAdapter, TtsCapabilities, TtsOpenOpts, TtsProviderParams, TtsSession } from "../../../../voice/tts/shared/contract.js";
import { parseAaiParams, type AaiTtsParams } from "./params.js";

function mapParams(params: TtsProviderParams, opts: TtsOpenOpts): AaiTtsParams {
  return parseAaiParams(params, { voice: opts.voice, language: opts.language });
}

const capabilities: TtsCapabilities = {
  provider: "assemblyai",
  implemented: true,
  languageMode: "pinned",
  models: TTS_MODELS.assemblyai,
  voices: getVoices("assemblyai"),
  canSpeak: (code: string | null) => code !== null && isAaiTtsLanguage(code),
  defaultVoice: (code: string) => defaultVoice("assemblyai", code),
};

function adaptSession(aai: Awaited<ReturnType<typeof openAaiTts>>): TtsSession {
  return {
    speak(text: string) { aai.speak(text); },
    whenIdle() { return aai.whenIdle(); },
    cancel() { aai.cancel(); },
    close() { aai.close(); },
  };
}

export const assemblyaiTts1Adapter: TtsAdapter = {
  capabilities,
  async open(opts: TtsOpenOpts): Promise<TtsSession> {
    // Per-pipeline params come from `TtsConfig.params`; `open` reads `opts.params`.
    // `voice`/`language` in params override the resolved caller values; defaults preserve AAI behavior.
    // AssemblyAI key = `config.assemblyAiApiKey` (caller-injected); never a Gemini key.
    const p = mapParams(opts.params, opts);
    const voice = normalizeVoice("assemblyai", p.voice) ?? opts.voice;
    const aaiOpts: AaiTtsOpts = {
      host: p.host,
      apiKey: p.apiKey ?? "",
      voice,
      language: p.language,
      onAudio: opts.onAudio,
      onWords: opts.params.onWords as ((words: TtsWord[]) => void) | undefined,
      onError: opts.onError,
      // preserve baseline: an unexpected close after ready is a TTS error, not silence
      onClose: (code, reason) => opts.onError(new Error(`AssemblyAI TTS closed (${code}): ${reason}`)),
      WebSocketImpl: opts.params.WebSocketImpl as AaiTtsOpts["WebSocketImpl"] | undefined,
      wordBoundaries: p.wordBoundaries,
    };
    const session = await openAaiTts(aaiOpts);
    return adaptSession(session);
  },
};

// Re-export for verify.ts
export { openAaiTts } from "./aaiTts.js";
export { parseAaiParams } from "./params.js";
export type { AaiTtsParams } from "./params.js";
export type { TtsWord };
