import { describe, expect, it } from "vitest";
import { chooseLanguage, greetingLanguage, languageName, MIN_LANGUAGE_CONFIDENCE, ttsLanguageFor, ttsVoiceFor } from "../src/voice/language.js";

describe("language", () => {
  it("names known languages and falls back to English", () => {
    expect(languageName("it")).toBe("Italian");
    expect(languageName("xx")).toBe("English");
    expect(languageName(null)).toBe("English");
  });

  it("greets in the only configured language, else English", () => {
    expect(greetingLanguage(["it"])).toBe("it");
    expect(greetingLanguage(["en", "it"])).toBe("en");
    expect(greetingLanguage([])).toBe("en");
  });

  it("AAI TTS pins a supported language and falls back for others", () => {
    expect(ttsLanguageFor("assemblyai", "it")).toEqual({ language: "italian", fellBack: false });
    expect(ttsLanguageFor("assemblyai", "ja")).toEqual({ language: "english", fellBack: true });
    expect(ttsLanguageFor("gemini", "ja")).toEqual({ language: "Japanese", fellBack: false });
  });

  it("keeps an explicit voice only when it belongs to the provider", () => {
    expect(ttsVoiceFor("assemblyai", "aai-giada", "it")).toBe("aai-giada");
    expect(ttsVoiceFor("assemblyai", "juergen", "de")).toBe("aai-klausjurgen");
    expect(ttsVoiceFor("assemblyai", "Kore", "it")).toBe("aai-giada");
    expect(ttsVoiceFor("gemini", "Puck", "it")).toBe("Puck");
    expect(ttsVoiceFor("gemini", "aai-giada", "it")).toBe("Kore");
  });

  it("accepts a detected language only above the confidence threshold", () => {
    expect(chooseLanguage("en", "ru", 0.87, "en")).toEqual({ code: "ru", accepted: true });
    expect(chooseLanguage("en", "ru", 0.3, "en")).toEqual({ code: "en", accepted: false });
    expect(chooseLanguage("it", null, 0.9, "en")).toEqual({ code: "it", accepted: false });
    expect(chooseLanguage("en", "sk", 0.8, "en")).toEqual({ code: "sk", accepted: true });
  });

  it("treats the threshold as inclusive and rejects missing confidence", () => {
    expect(MIN_LANGUAGE_CONFIDENCE).toBe(0.6);
    expect(chooseLanguage("en", "ru", 0.6, "en")).toEqual({ code: "ru", accepted: true });
    expect(chooseLanguage("en", "ru", 0.59, "en")).toEqual({ code: "en", accepted: false });
    expect(chooseLanguage("en", "ru", null, "en")).toEqual({ code: "en", accepted: false });
  });

  it("uses the default code when there is no previous language", () => {
    expect(chooseLanguage("", "ru", 0.3, "de")).toEqual({ code: "de", accepted: false });
    expect(chooseLanguage("", "ru", 0.9, "de")).toEqual({ code: "ru", accepted: true });
  });

  it("names STT languages beyond the original small map", () => {
    expect(languageName("sk")).toBe("Slovak");
    expect(languageName("fa")).toBe("Persian");
    expect(languageName("yue")).toBe("Cantonese");
    expect(languageName("zz")).toBe("English");
  });
});
