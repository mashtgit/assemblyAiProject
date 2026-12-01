import { describe, expect, it } from "vitest";
import { ttsCandidates } from "../src/voice/tts/router.js";

describe("ttsCandidates", () => {
  it("returns only the selected pipeline", () => {
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "it",
    })).toEqual([
      { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "it" },
    ]);
  });

  it("keeps the selected provider for an unsupported language (no implicit cross-provider route)", () => {
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "ru",
    })).toEqual([
      { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "ru" },
    ]);
    expect(ttsCandidates({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      language: "ru",
    })).toEqual([
      { provider: "gemini", modelId: "gemini-3.8-flash-tts", language: "ru" },
    ]);
  });

  it("does not implicitly add a Gemini or AssemblyAI fallback", () => {
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "es",
    })).toHaveLength(1);
    expect(ttsCandidates({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      language: "fr",
    })).toHaveLength(1);
  });

  it("appends an explicit fallback only when allowCrossProviderFallback is true", () => {
    const fallback = { provider: "gemini" as const, modelId: "gemini-3.8-flash-tts", language: "fr" };
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "fr",
      allowCrossProviderFallback: true,
      fallback,
    })).toEqual([
      { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "fr" },
      fallback,
    ]);
  });

  it("defaults allowCrossProviderFallback to false", () => {
    const fallback = { provider: "gemini" as const, modelId: "gemini-3.8-flash-tts", language: "fr" };
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "fr",
      fallback,
    })).toEqual([
      { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "fr" },
    ]);
  });

  it("ignores an explicit fallback when allowCrossProviderFallback is false", () => {
    expect(ttsCandidates({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      language: "fr",
      allowCrossProviderFallback: false,
      fallback: { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "fr" },
    })).toEqual([
      { provider: "gemini", modelId: "gemini-3.8-flash-tts", language: "fr" },
    ]);
  });

  it("does not append a null fallback when allowCrossProviderFallback is true", () => {
    expect(ttsCandidates({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "fr",
      allowCrossProviderFallback: true,
      fallback: null,
    })).toEqual([
      { provider: "assemblyai", modelId: "assemblyai-tts-1", language: "fr" },
    ]);
  });
});
