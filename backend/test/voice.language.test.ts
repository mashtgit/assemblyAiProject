import { describe, expect, it } from "vitest";
import { greetingLanguage, languageName, ttsLanguageFor, ttsVoiceFor } from "../src/voice/language.js";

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
});
