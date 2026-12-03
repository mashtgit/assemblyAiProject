// Placeholder for a future custom TTS provider: the adapter already exists in
// tts/pipelines/grok-tts, but no TtsConfig row is seeded yet. No logic here.
export const grokPipeline = {
  id: "custom/grok",
  provider: "grok",
  languageMode: "auto",
  status: "planned",
} as const;
