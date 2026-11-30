// Provider-agnostic TTS pipeline contract. Adapters implement TtsAdapter;
// the bridge/session layer only depends on these types.

import type { TtsProvider, VoiceInfo } from "../../catalog.js";

export type PipelineId = string; // TtsConfig.id, or "default" for the null config
export type LanguageMode = "pinned" | "auto" | "param";
export type TtsVoiceMap = Record<PipelineId, string | null>;
export type TtsProviderParams = Record<string, unknown>;

export type TtsSession = {
  speak(text: string): void;
  whenIdle(): Promise<void>;
  cancel(): void;
  close(): void;
};

export type TtsCapabilities = {
  provider: TtsProvider;
  implemented: boolean;
  languageMode: LanguageMode;
  models: readonly string[];
  voices: readonly VoiceInfo[];
  canSpeak(code: string | null): boolean;
  defaultVoice(code: string): string;
};

export type TtsOpenOpts = {
  provider: TtsProvider;
  modelId: string;
  language: string;
  voice: string;
  params: TtsProviderParams;
  onAudio: (base64Mulaw: string) => void;
  onError: (err: Error) => void;
  onRetry?: (attempt: number, status: number, delayMs: number) => void;
};

export type TtsAdapter = {
  capabilities: TtsCapabilities;
  open(opts: TtsOpenOpts): Promise<TtsSession>;
};
