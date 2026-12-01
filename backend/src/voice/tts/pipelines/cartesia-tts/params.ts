// Cartesia TTS params — placeholder for future implementation.
// TODO: Replace with actual Cartesia TTS parameters when available.
// TODO: `endpoint`, `auth`, `audioFormat`, `voice` are placeholders; fill in when the real adapter lands.
// Read from TtsConfig.params with defaults; this stub adapter does NOT implement anything and `open` throws.
// Per-pipeline key isolation: never read AssemblyAI or Gemini keys.
export type CartesiaTtsParams = {
  /** Cartesia API endpoint (placeholder) */
  // TODO: confirm endpoint shape for real Cartesia TTS
  endpoint?: string;
  /** Cartesia auth (placeholder: key/token/header shape TBD) */
  // TODO: confirm auth scheme for real Cartesia TTS
  auth?: unknown;
  /** Audio format (placeholder) */
  // TODO: confirm output audio format for real Cartesia TTS
  audioFormat?: string;
  /** Voice identifier (placeholder) */
  // TODO: confirm voice ids for real Cartesia TTS
  voice?: string;
  /** Cartesia API key (placeholder) */
  // TODO: confirm key source for real Cartesia TTS
  apiKey?: string;
  /** Model identifier (placeholder) */
  // TODO: confirm model ids for real Cartesia TTS
  model?: string;
  /** Sample rate (placeholder) */
  // TODO: confirm sample rate for real Cartesia TTS
  sampleRate?: number;
  // Allow arbitrary future fields
  [key: string]: unknown;
};
