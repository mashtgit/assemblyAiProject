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

  it("keeps a confident detected language but asks to repeat on low confidence", () => {
    expect(chooseLanguage("ru", "de", 0.464, "en", ["de", "ru"], "Welcher Tag ist heute?"))
      .toEqual({ code: "de", accepted: true, repeat: false, reason: "detected" });
    expect(chooseLanguage("ru", "it", 0.2, "en", [], "Ciao, come stai oggi?"))
      .toEqual({ code: "ru", accepted: false, repeat: true, reason: "unclear" });
    expect(chooseLanguage("en", "ru", 0.87, "en", ["en", "ru"], "привет, как дела?"))
      .toEqual({ code: "ru", accepted: true, repeat: false, reason: "detected" });
    expect(chooseLanguage("en", "sk", 0.8, "en", ["en", "sk"], "Ako sa máš?"))
      .toEqual({ code: "sk", accepted: true, repeat: false, reason: "detected" });
  });

  it("replies in English when the detected language is not supported", () => {
    expect(chooseLanguage("ru", "ka", 0.9, "en", ["en", "ru"], "áƒ’áƒáƒ›áƒáƒ áƒ¯áƒáƒ‘áƒ"))
      .toEqual({ code: "en", accepted: false, repeat: false, reason: "unsupported" });
    expect(chooseLanguage("it", "ka", 0.9, "en", ["en", "it"], "შენ ქართული იცი?"))
      .toEqual({ code: "en", accepted: false, repeat: false, reason: "unsupported" });
    expect(chooseLanguage("it", "zz", 0.9, "en", ["en", "it"], "Whatever this is"))
      .toEqual({ code: "en", accepted: false, repeat: false, reason: "unsupported" });
  });

  it("treats English as always supported", () => {
    expect(chooseLanguage("ru", "en", 0.9, "en", ["ru"], "Hello, how are you?"))
      .toEqual({ code: "en", accepted: true, repeat: false, reason: "detected" });
  });

  it("asks to repeat on a short low-confidence utterance", () => {
    expect(chooseLanguage("ru", "it", 0.235, "en", ["en", "ru"], "Cavie"))
      .toEqual({ code: "ru", accepted: false, repeat: true, reason: "unclear" });
    expect(chooseLanguage("", "it", 0.235, "de", [], "Cavie"))
      .toEqual({ code: "de", accepted: false, repeat: true, reason: "unclear" });
  });

  it("marks a long low-confidence utterance unclear", () => {
    expect(chooseLanguage("es", "es", 0.233, "en", [], "Che giorno è oggi?"))
      .toEqual({ code: "es", accepted: false, repeat: true, reason: "unclear" });
  });
  it("keeps a long utterance with confidence above 0.30 detected", () => {
    expect(chooseLanguage("de", "de", 0.334, "en", [], "Wo liegt die Stadt Minsk?"))
      .toEqual({ code: "de", accepted: true, repeat: false, reason: "detected" });
  });

  it("marks a short utterance unclear just below 0.35", () => {
    expect(chooseLanguage("ru", "it", 0.334, "en", ["en", "ru"], "Cavie"))
      .toEqual({ code: "ru", accepted: false, repeat: true, reason: "unclear" });
  });

  it("supports all speakable languages when the supported set is empty", () => {
    expect(chooseLanguage("en", "ja", 0.4, "en", [], "ã“ã‚“ã«ã¡ã¯ä¸–ç•Œ"))
      .toEqual({ code: "ja", accepted: true, repeat: false, reason: "detected" });
  });

  it("keeps the previous language when no language is detected", () => {
    expect(chooseLanguage("it", null, 0.9, "en", ["en", "it"], "Buongiorno a tutti"))
      .toEqual({ code: "it", accepted: false, repeat: false, reason: "fallback" });
    expect(chooseLanguage("", null, 0.9, "de", [], "Guten Tag zusammen"))
      .toEqual({ code: "de", accepted: false, repeat: false, reason: "fallback" });
  });

  it("does not mark a short utterance unclear when confidence is null", () => {
    expect(chooseLanguage("ru", "it", null, "en", ["it"], "Cavie"))
      .toEqual({ code: "it", accepted: true, repeat: false, reason: "detected" });
  });

  it("names STT languages beyond the original small map", () => {
    expect(languageName("sk")).toBe("Slovak");
    expect(languageName("fa")).toBe("Persian");
    expect(languageName("yue")).toBe("Cantonese");
    expect(languageName("zz")).toBe("English");
  });
});
