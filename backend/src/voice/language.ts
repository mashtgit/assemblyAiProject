import { AAI_LANGUAGE_NAMES, defaultVoice, isAaiTtsLanguage, isValidVoice, normalizeVoice, type TtsProvider } from "./catalog.js";

// The 32 codes recognized by AssemblyAI-STT-3.7 plus common extra codes.
// Unknown codes still fall back to English via languageName().
export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", es: "Spanish", de: "German", fr: "French", it: "Italian", pt: "Portuguese",
  nl: "Dutch", pl: "Polish", tr: "Turkish", ru: "Russian", uk: "Ukrainian", ar: "Arabic",
  hi: "Hindi", ja: "Japanese", ko: "Korean", zh: "Chinese",
  af: "Afrikaans", ca: "Catalan", da: "Danish", et: "Estonian", fi: "Finnish", gl: "Galician",
  he: "Hebrew", mr: "Marathi", no: "Norwegian", nn: "Norwegian Nynorsk", fa: "Persian",
  ro: "Romanian", sv: "Swedish", ur: "Urdu", vi: "Vietnamese", xh: "Xhosa", zu: "Zulu",
  yue: "Cantonese",
  cs: "Czech", sk: "Slovak", sr: "Serbian", el: "Greek", hu: "Hungarian", th: "Thai", id: "Indonesian",
};

export function languageName(code: string | null | undefined): string {
  if (!code) return LANGUAGE_NAMES.en;
  return LANGUAGE_NAMES[code] ?? languageName(null);
}

export type LanguageDecision = {
  code: string;
  accepted: boolean;
  repeat: boolean;
  reason: "detected" | "unsupported" | "unclear" | "fallback";
};

// True when either TTS provider can synthesize the language. Gemini accepts any
// language we can name; AAI TTS-1 is limited to its six-code list.
export function canSpeakLanguage(code: string | null): boolean {
  if (!code) return false;
  return isAaiTtsLanguage(code) || code in LANGUAGE_NAMES;
}

// Detect every language; reply in it when speakable and supported, otherwise
// reply in English. Low-confidence turns ask the caller to repeat: confidence
// otherwise never vetoes a supported language.
export function chooseLanguage(
  previous: string,
  detected: string | null,
  confidence: number | null,
  defaultCode: string,
  supportedCodes: string[] = [],
  transcript = "",
): LanguageDecision {
  const spoken = transcript.replace(/[^\p{L}\p{N}]/gu, "");
  if ((confidence !== null && confidence < 0.30) || (confidence !== null && confidence < 0.35 && spoken.length < 12)) {
    return { code: previous || defaultCode, accepted: false, repeat: true, reason: "unclear" };
  }
  if (detected) {
    const speakable = canSpeakLanguage(detected);
    const supported = speakable && (
      supportedCodes.length === 0 || detected === "en" || supportedCodes.includes(detected)
    );
    return supported
      ? { code: detected, accepted: true, repeat: false, reason: "detected" }
      : { code: "en", accepted: false, repeat: false, reason: "unsupported" };
  }
  return { code: previous || defaultCode, accepted: false, repeat: false, reason: "fallback" };
}

// The language the greeting is spoken in before the caller says anything.
// A single configured language is a strong hint; otherwise start in English.
export function greetingLanguage(languageCodes: string[]): string {
  return languageCodes.length === 1 ? languageCodes[0] : "en";
}

// AssemblyAI TTS pins one language per WebSocket session, so a language it
// cannot speak falls back to English (the caller still gets a reply).
export function ttsLanguageFor(provider: TtsProvider, code: string): { language: string; fellBack: boolean } {
  const iso = code === "english" ? "en" : code;
  if (provider === "gemini") return { language: languageName(iso), fellBack: false };
  if (isAaiTtsLanguage(iso)) return { language: AAI_LANGUAGE_NAMES[iso], fellBack: false };
  return { language: AAI_LANGUAGE_NAMES.en, fellBack: true };
}

// Explicit agent voice wins when it belongs to the provider; otherwise pick a
// native voice for the reply language.
export function ttsVoiceFor(provider: TtsProvider, agentVoice: string | null, code: string): string {
  const explicit = agentVoice ? normalizeVoice(provider, agentVoice) : null;
  if (explicit && isValidVoice(provider, explicit)) return explicit;
  return defaultVoice(provider, code);
}
