import { describe, expect, it } from "vitest";
import {
  TTS_MODELS,
  defaultVoice,
  getVoices,
  isTtsProvider,
  normalizeVoice,
} from "../src/voice/catalog.js";

describe("TTS pipeline contract", () => {
  it("registers stub providers with no models, voices or defaults", () => {
    expect(TTS_MODELS.grok).toEqual([]);
    expect(TTS_MODELS.cartesia).toEqual([]);
    expect(isTtsProvider("grok")).toBe(true);
    expect(isTtsProvider("cartesia")).toBe(true);
    expect(getVoices("grok")).toEqual([]);
    expect(getVoices("cartesia")).toEqual([]);
    expect(defaultVoice("grok", "en")).toBe("");
    expect(defaultVoice("cartesia", "en")).toBe("");
  });

  it("never maps stub-provider voices onto AssemblyAI voices", () => {
    expect(normalizeVoice("grok", "aai-kyla")).toBeNull();
    expect(normalizeVoice("cartesia", "aai-kyla")).toBeNull();
  });

  it("keeps existing provider voice behavior", () => {
    expect(normalizeVoice("assemblyai", "alba")).toBe("aai-alba");
    expect(normalizeVoice("gemini", "Kore")).toBe("Kore");
    expect(normalizeVoice("gemini", "aai-kyla")).toBeNull();
  });
});
