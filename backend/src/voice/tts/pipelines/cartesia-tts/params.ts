// Cartesia TTS params — placeholder for future implementation.
// TODO: Replace with actual Cartesia TTS parameters when available.
// Expected: apiKey, model, voice, maybe audioFormat, sampleRate, etc.
export type CartesiaTtsParams = {
  /** Cartesia API key (placeholder) */
  apiKey?: string;
  /** Model identifier (placeholder) */
  model?: string;
  /** Voice identifier (placeholder) */
  voice?: string;
  /** Audio format (placeholder) */
  audioFormat?: string;
  /** Sample rate (placeholder) */
  sampleRate?: number;
  // Allow arbitrary future fields
  [key: string]: unknown;
};