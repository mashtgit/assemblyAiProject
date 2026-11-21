import { AAI_LANGUAGE_NAMES, defaultVoice, isAaiTtsLanguage, isValidVoice, normalizeVoice, type TtsProvider } from "./catalog.js";

export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", es: "Spanish", de: "German", fr: "French", it: "Italian", pt: "Portuguese",
  nl: "Dutch", pl: "Polish", tr: "Turkish", ru: "Russian", uk: "Ukrainian", ar: "Arabic",
  hi: "Hindi", ja: "Japanese", ko: "Korean", zh: "Chinese",
};

export function languageName(code: string | null | undefined): string {
  if (!code) return LANGUAGE_NAMES.en;
  return LANGUAGE_NAMES[code] ?? languageName(null);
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
