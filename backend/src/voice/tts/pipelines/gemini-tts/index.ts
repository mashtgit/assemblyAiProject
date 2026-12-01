// Gemini TTS pipeline exports

export { geminiTtsAdapter } from "./adapter.js";
export { openGeminiTts, geminiStreamError } from "./adapter.js";
export type { GeminiTtsError, GeminiTtsOpts } from "./adapter.js";
export type { GeminiTtsParams } from "./params.js";
export { parseGeminiParams, parseGeminiPlatformApi, DEFAULT_GEMINI_TTS_VOICE, DEFAULT_GEMINI_LOCATION, DEFAULT_GEMINI_AUDIO_MIME, DEFAULT_GEMINI_RESPONSE_MODALITIES } from "./params.js";
export { verifyGeminiVertex, verifyGeminiDirect } from "./verify.js";