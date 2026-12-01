// AAI TTS params — only fields the adapter passes to the provider.
// All values come from TtsConfig.params + resolved voice/language.
export type AaiTtsParams = {
  /** AssemblyAI TTS WebSocket host (e.g., "streaming.assemblyai.com") */
  host: string;
  /** Voice ID (e.g., "aai-alba") — already normalized */
  voice: string;
  /** Language code (e.g., "en") — pinned in WS URL for AAI */
  language: string;
  /** Audio encoding; always "pcm_mulaw" for Twilio */
  encoding?: "pcm_mulaw";
  /** Sample rate; always 8000 for Twilio */
  sampleRate?: 8000;
  /** Request word boundaries */
  wordBoundaries?: boolean;
};