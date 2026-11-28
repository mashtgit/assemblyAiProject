import { describe, expect, it } from "vitest";
import { chooseLanguage, detectScript, greetingLanguage, languageName, scriptLanguage, ttsLanguageFor, ttsVoiceFor } from "../src/voice/language.js";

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

  it("trusts a detected language whose script matches the words", () => {
    expect(chooseLanguage("ru", "de", "en", ["de", "ru"], "Welcher Tag ist heute?"))
      .toEqual({ code: "de", accepted: true, reason: "detected" });
    expect(chooseLanguage("en", "ru", "en", ["en", "ru"], "привет, как дела?"))
      .toEqual({ code: "ru", accepted: true, reason: "detected" });
    expect(chooseLanguage("en", "sk", "en", ["en", "sk"], "Ako sa máš?"))
      .toEqual({ code: "sk", accepted: true, reason: "detected" });
  });

  it("overrides a Latin label on Cyrillic words", () => {
    expect(chooseLanguage("de", "de", "en", [], "Я тебя не расслышал."))
      .toEqual({ code: "ru", accepted: true, reason: "script" });
  });

  it("does not guess a Latin language from a wrong non-Latin label", () => {
    expect(chooseLanguage("ru", "ru", "en", [], "Quanti anni hai?"))
      .toEqual({ code: "en", accepted: true, reason: "script" });
  });

  it("overrides a Chinese label when the words contain kana", () => {
    expect(chooseLanguage("en", "zh", "en", [], "何歳ですか。"))
      .toEqual({ code: "ja", accepted: true, reason: "script" });
  });

  it("trusts ja on Han-heavy words that also contain kana", () => {
    expect(chooseLanguage("en", "ja", "en", [], "民宿市はどこに位置していますか。"))
      .toEqual({ code: "ja", accepted: true, reason: "detected" });
  });

  it("falls back to the previous language when no language is detected", () => {
    expect(chooseLanguage("it", null, "en", ["en", "it"], "Buongiorno a tutti"))
      .toEqual({ code: "it", accepted: false, reason: "fallback" });
    expect(chooseLanguage("", null, "de", [], "Guten Tag zusammen"))
      .toEqual({ code: "de", accepted: false, reason: "fallback" });
  });

  it("replies in English when the detected language is not speakable", () => {
    expect(chooseLanguage("ru", "ka", "en", ["en", "ru"], "შენ ქართული იცი?"))
      .toEqual({ code: "en", accepted: false, reason: "unsupported" });
    expect(chooseLanguage("it", "zz", "en", ["en", "it"], "Whatever this is"))
      .toEqual({ code: "en", accepted: true, reason: "script" });
  });

  it("keeps English always supported", () => {
    expect(chooseLanguage("ru", "en", "en", ["ru"], "Hello, how are you?"))
      .toEqual({ code: "en", accepted: true, reason: "detected" });
  });

  it("supports all speakable languages when the supported set is empty", () => {
    expect(chooseLanguage("en", "ja", "en", [], "こんにちは世界"))
      .toEqual({ code: "ja", accepted: true, reason: "detected" });
  });

  it("trusts a short readable utterance regardless of confidence", () => {
    expect(chooseLanguage("ru", "it", "en", ["it"], "Cavie"))
      .toEqual({ code: "it", accepted: true, reason: "detected" });
  });

  it("detects scripts and defaults only where the script is decisive", () => {
    expect(detectScript("Я тебя не расслышал.")).toBe("cyrillic");
    expect(detectScript("何歳ですか。")).toBe("kana");
    expect(detectScript("Dove si trova la città di Minsk?")).toBe("latin");
    expect(detectScript("შენ ქართული იცი?")).toBeNull();
    expect(scriptLanguage("Я тебя не расслышал.")).toBe("ru");
    expect(scriptLanguage("何歳ですか。")).toBe("ja");
    expect(scriptLanguage("Dove si trova la città di Minsk?")).toBeNull();
    expect(scriptLanguage("民宿市はどこに位置していますか。")).toBe("ja");
    expect(scriptLanguage("შენ ქართული იცი?")).toBeNull();
  });

  it("names STT languages beyond the original small map", () => {
    expect(languageName("sk")).toBe("Slovak");
    expect(languageName("fa")).toBe("Persian");
    expect(languageName("yue")).toBe("Cantonese");
    expect(languageName("zz")).toBe("English");
  });
});
