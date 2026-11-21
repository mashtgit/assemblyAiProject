import { describe, expect, it } from "vitest";
import { ttsCandidates } from "../src/voice/tts/router.js";

describe("ttsCandidates", () => {
  it("keeps AssemblyAI first for a supported language", () => {
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "it",
      geminiAvailable: false,
    })).toEqual([
      { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "it" },
    ]);
  });

  it("adds Gemini as open-time fallback for supported AssemblyAI languages", () => {
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "es",
      geminiAvailable: true,
    })).toEqual([
      { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "es" },
      { provider: "gemini", modelId: "gemini-3.8-flash-tts", language: "es" },
    ]);
  });

  it("routes an unsupported AssemblyAI language to Gemini when available", () => {
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "ru",
      geminiAvailable: true,
    })).toEqual([
      { provider: "gemini", modelId: "gemini-3.8-flash-tts", language: "ru" },
    ]);
  });

  it("falls back to English AssemblyAI with an explicit warning when Gemini is unavailable", () => {
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "ru",
      geminiAvailable: false,
    })).toEqual([
      {
        provider: "assemblyai",
        modelId: "assemblyai-tts-1",
        language: "en",
        warning: "AssemblyAI TTS does not support ru; using English",
      },
    ]);
  });

  it("uses configured Gemini and only falls back to AssemblyAI for supported languages", () => {
    expect(ttsCandidates({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      language: "fr",
      geminiAvailable: true,
    })).toEqual([
      { provider: "gemini", modelId: "gemini-3.8-flash-tts", language: "fr" },
      { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "fr" },
    ]);
    expect(ttsCandidates({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      language: "ru",
      geminiAvailable: true,
    })).toEqual([
      { provider: "gemini", modelId: "gemini-3.8-flash-tts", language: "ru" },
    ]);
  });
});
