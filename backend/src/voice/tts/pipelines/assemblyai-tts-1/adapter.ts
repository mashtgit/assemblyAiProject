// AssemblyAI TTS adapter — wraps openAaiTts to match TtsAdapter contract.

import type { TtsProvider } from "../../../catalog.js";
import { TTS_MODELS, getVoices, defaultVoice, isAaiTtsLanguage, type VoiceInfo } from "../../../catalog.js";
import { openAaiTts, type AaiTtsOpts, type TtsWord } from "./aaiTts.js";
import type { TtsAdapter, TtsCapabilities, TtsOpenOpts, TtsProviderParams, TtsSession } from "../../../../voice/tts/shared/contract.js";
import type { AaiTtsParams } from "./params.js";

function mapParams(params: TtsProviderParams): AaiTtsParams {
  return {
    host: String(params.host ?? "streaming.assemblyai.com"),
    voice: String(params.voice ?? ""),
    language: String(params.language ?? "en"),
    encoding: "pcm_mulaw",
    sampleRate: 8000,
    wordBoundaries: true,
  };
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
    const p = mapParams(opts.params);
    const aaiOpts: AaiTtsOpts = {
      host: p.host,
      apiKey: String(opts.params.apiKey ?? ""),
      voice: opts.voice,
      language: opts.language,
      onAudio: opts.onAudio,
      onWords: opts.params.onWords as ((words: TtsWord[]) => void) | undefined,
      onError: opts.onError,
    };
    const session = await openAaiTts(aaiOpts);
    return adaptSession(session);
  },
};

// Re-export for verify.ts
export { openAaiTts } from "./aaiTts.js";
export type { AaiTtsParams } from "./params.js";
export type { TtsWord };