// Gemini TTS params — only fields the adapter passes to the provider.
// All values come from TtsConfig.params + resolved voice/language.
// Supports both Vertex AI (service account) and legacy generativelanguage (API key).
export type GeminiTtsParams = {
  /** Service account credentials for Gemini Enterprise (Vertex AI) */
  credentials?: {
    client_email: string;
    private_key: string;
  };
  /** Google Cloud project ID (required for Vertex AI) */
  projectId?: string;
  /** Bare API key for legacy generativelanguage API (used when no service account) */
  apiKey?: string;
  /** Model ID (e.g., "gemini-3.8-flash-tts") */
  model: string;
  /** Voice name (e.g., "Kore") — exact Gemini voice name */
  voice: string;
  /** Vertex AI location: "global" | "us" | "eu". Defaults to "global" */
  location?: string;
  /** Base URL for legacy API. Defaults to generativelanguage.googleapis.com */
  baseUrl?: string;
};