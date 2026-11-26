import { describe, expect, it } from "vitest";
import { chooseLanguage, greetingLanguage, languageName, ttsLanguageFor, ttsVoiceFor } from "../src/voice/language.js";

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

  it("replies in the detected language even when confidence is low", () => {
    expect(chooseLanguage("ru", "de", 0.464, "en")).toEqual({ code: "de", accepted: true, repeat: false });
    expect(chooseLanguage("ru", "it", 0.2, "en")).toEqual({ code: "it", accepted: true, repeat: false });
    expect(chooseLanguage("en", "ru", 0.87, "en")).toEqual({ code: "ru", accepted: true, repeat: false });
    expect(chooseLanguage("en", "sk", 0.8, "en")).toEqual({ code: "sk", accepted: true, repeat: false });
  });

  it("asks to repeat in the previous language when no TTS can speak the detected language", () => {
    expect(chooseLanguage("it", "ka", 0.9, "en")).toEqual({ code: "it", accepted: false, repeat: true });
    expect(chooseLanguage("it", "zz", 0.9, "en")).toEqual({ code: "it", accepted: false, repeat: true });
  });

  it("asks to repeat in English when no previous language exists", () => {
    expect(chooseLanguage("", "ka", 0.9, "en")).toEqual({ code: "en", accepted: false, repeat: true });
  });

  it("keeps the previous language when no language is detected", () => {
    expect(chooseLanguage("it", null, 0.9, "en")).toEqual({ code: "it", accepted: false, repeat: false });
    expect(chooseLanguage("", null, 0.9, "de")).toEqual({ code: "de", accepted: false, repeat: false });
  });

  it("names STT languages beyond the original small map", () => {
    expect(languageName("sk")).toBe("Slovak");
    expect(languageName("fa")).toBe("Persian");
    expect(languageName("yue")).toBe("Cantonese");
    expect(languageName("zz")).toBe("English");
  });
});
