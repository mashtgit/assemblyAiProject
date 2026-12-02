import { describe, expect, it } from "vitest";
import { answerLanguage, answerSupportedLanguages, chooseLanguage, detectScript, greetingLanguage, languageName, resolvePipelineVoice, scriptLanguage, ttsLanguageFor, ttsVoiceFor } from "../src/voice/language.js";
import { getAdapter } from "../src/voice/tts/registry.js";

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
  it("adapter language modes: AAI pinned vs Gemini auto vs stub param", () => {
    const aai = getAdapter("assemblyai");
    const gemini = getAdapter("gemini");
    const grok = getAdapter("grok");
    const cartesia = getAdapter("cartesia");

    expect(aai.capabilities.languageMode).toBe("pinned");
    expect(gemini.capabilities.languageMode).toBe("auto");
    expect(grok.capabilities.languageMode).toBe("param");
    expect(cartesia.capabilities.languageMode).toBe("param");

    // AAI pinned: six codes -> native name, others -> English fellBack
    expect(ttsLanguageFor(aai, "it")).toEqual({ language: "italian", fellBack: false });
    expect(ttsLanguageFor(aai, "ja")).toEqual({ language: "english", fellBack: true });
    // Gemini auto: named language, no fall back
    expect(ttsLanguageFor(gemini, "it")).toEqual({ language: "Italian", fellBack: false });
    expect(ttsLanguageFor(gemini, "ja")).toEqual({ language: "Japanese", fellBack: false });
    // stubs param: pass-through language name, honest no fall back (not used)
    expect(ttsLanguageFor(grok, "it")).toEqual({ language: "Italian", fellBack: false });
    expect(ttsLanguageFor(cartesia, "ja")).toEqual({ language: "Japanese", fellBack: false });

    // provider-string outputs are unchanged
    expect(ttsLanguageFor("assemblyai", "it")).toEqual({ language: "italian", fellBack: false });
    expect(ttsLanguageFor("assemblyai", "ja")).toEqual({ language: "english", fellBack: true });
    expect(ttsLanguageFor("gemini", "ja")).toEqual({ language: "Japanese", fellBack: false });
    // null / unknown -> existing behavior for provider
    expect(ttsLanguageFor(null, "it")).toEqual({ language: "italian", fellBack: false });
    expect(ttsLanguageFor(null, "ja")).toEqual({ language: "english", fellBack: true });
  });

  it("ttsVoiceFor accepts a provider or adapter", () => {
    expect(ttsVoiceFor(getAdapter("assemblyai"), "aai-giada", "it")).toBe("aai-giada");
    expect(ttsVoiceFor(getAdapter("assemblyai"), "Kore", "it")).toBe("aai-giada");
    expect(ttsVoiceFor(getAdapter("gemini"), "Puck", "it")).toBe("Puck");
    expect(ttsVoiceFor(getAdapter("gemini"), "aai-giada", "it")).toBe("Kore");
    expect(ttsVoiceFor("assemblyai", "aai-giada", "it")).toBe("aai-giada");
    // stub adapter has no voices and no default
    expect(ttsVoiceFor(getAdapter("grok"), "aai-giada", "it")).toBe("");
  });

  it("per-pipeline voice: ttsVoices[pipelineId] ?? null, switching keeps both", () => {
    const agent = {
      ttsVoices: { default: "aai-mary", tts_a: "aai-eve", tts_b: "aai-alba" },
    };
    const aai = getAdapter("assemblyai");
    // switching pipeline keeps both pipelines' voices
    expect(ttsVoiceFor(aai, resolvePipelineVoice(agent, "tts_a"), "en")).toBe("aai-eve");
    expect(ttsVoiceFor(aai, resolvePipelineVoice(agent, "tts_b"), "en")).toBe("aai-alba");
    // default pipeline id
    expect(resolvePipelineVoice(agent, "default")).toBe("aai-mary");
    // no entry for pipeline -> null (no legacy `voice` fallback)
    expect(resolvePipelineVoice(agent, "tts_missing")).toBeNull();
    // nothing set -> null
    expect(resolvePipelineVoice({ ttsVoices: {} }, "default")).toBeNull();
    expect(resolvePipelineVoice({}, "default")).toBeNull();
  });

  it("answerLanguage derives actual language from first sentence script", () => {
    // decisive non-Latin script overrides the route
    expect(answerLanguage("Я тебя не расслышал.", "en")).toBe("ru");
    expect(answerLanguage("何歳ですか。", "en")).toBe("ja");
    expect(answerLanguage("안녕하세요", "en")).toBe("ko");
    // route already matching the script is kept
    expect(answerLanguage("Я тебя не расслышал.", "ru")).toBe("ru");
    // ambiguous Latin keeps route
    expect(answerLanguage("Quanti anni hai?", "it")).toBe("it");
    expect(answerLanguage("Dove si trova la città di Minsk?", "it")).toBe("it");
    expect(answerLanguage("Hello, how are you?", "it")).toBe("it");
    // unsupported -> en
    expect(answerLanguage("შენ ქართული იცი?", "ka")).toBe("en");
    expect(answerLanguage("Hello there.", "zz")).toBe("en");
    // shared supportedCodes still applies; en always allowed
    expect(answerLanguage("Я тебя не расслышал.", "en", ["en"])).toBe("en");
    expect(answerLanguage("Quanti anni hai?", "it", ["en"])).toBe("en");
    expect(answerLanguage("Quanti anni hai?", "it", ["en", "it"])).toBe("it");
  });

  it("pipeline 1: adapter-aware answerLanguage downgrades an unspeakable answer to en; others unchanged", () => {
    const aai = getAdapter("assemblyai");
    const gemini = getAdapter("gemini");
    // cyrillic answer spoken by pinned AAI TTS-1 -> en; without adapter unchanged
    expect(answerLanguage("Минск расположен в центре Беларуси.", "ru", [], aai)).toBe("en");
    expect(answerLanguage("Я тебя не расслышал.", "en", [], aai)).toBe("en");
    expect(answerLanguage("Минск расположен в центре Беларуси.", "ru")).toBe("ru");
    // speakable languages unchanged
    expect(answerLanguage("Heute ist Mittwoch.", "de", [], aai)).toBe("de");
    expect(answerLanguage("Ho 29 anni.", "it", [], aai)).toBe("it");
    // Gemini canSpeak is always true -> exact same result
    expect(answerLanguage("Минск расположен в центре Беларуси.", "ru", [], gemini)).toBe("ru");
  });

  it("answerSupportedLanguages: pinned AAI six codes, agent intersection, Gemini none", () => {
    const aai = getAdapter("assemblyai");
    const gemini = getAdapter("gemini");
    expect(answerSupportedLanguages(aai)).toEqual(["en", "es", "de", "fr", "it", "pt"]);
    expect(answerSupportedLanguages(aai, ["de", "it"])).toEqual(["de", "it"]);
    expect(answerSupportedLanguages(aai, ["ru"])).toEqual(["en"]);
    expect(answerSupportedLanguages(gemini, ["ru"])).toEqual([]);
    expect(answerSupportedLanguages(null)).toEqual([]);
  });

  it("chooseLanguage consults adapter canSpeak in addition to canSpeakLanguage without breaking outputs", () => {
    const aai = getAdapter("assemblyai");
    const gemini = getAdapter("gemini");
    const grok = getAdapter("grok");
    // shared supportedCodes (agent.languageCodes) still applies
    expect(chooseLanguage("en", "ru", "en", ["en", "ru"], "\u041f\u0440\u0438\u0432\u0435\u0442", aai))
      .toEqual(chooseLanguage("en", "ru", "en", ["en", "ru"], "\u041f\u0440\u0438\u0432\u0435\u0442"));
    // adapter canSpeak does not weaken current checks
    expect(chooseLanguage("en", "zz", "en", [], "???", aai)).toEqual({ code: "en", accepted: false, reason: "unsupported" });
    // adapter canSpeak is consulted in addition to canSpeakLanguage
    expect(chooseLanguage("en", "ja", "en", [], "\u3053\u3093\u306b\u3061\u306f", gemini).accepted).toBe(true);
    // stub adapter canSpeak=false never makes an unspeakable code speakable
    expect(chooseLanguage("en", "zz", "en", [], "???", grok)).toEqual({ code: "en", accepted: false, reason: "unsupported" });
  });
});