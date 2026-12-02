import { AAI_LANGUAGE_NAMES, AAI_TTS_LANGUAGES, defaultVoice, isAaiTtsLanguage, isValidVoice, normalizeVoice, type TtsProvider } from "./catalog.js";
import type { LanguageMode, TtsAdapter, TtsVoiceMap } from "./tts/shared/contract.js";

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

export type Script =
  | "latin" | "cyrillic" | "greek" | "arabic" | "hebrew"
  | "devanagari" | "thai" | "hangul" | "kana" | "han";

// Which languages use each script. A detected language outside its text's
// script is a wrong STT label, not a language the caller actually used.
const SCRIPT_LANGUAGES: Record<Script, string[]> = {
  latin: ["en", "es", "de", "fr", "it", "pt", "nl", "pl", "tr", "af", "ca", "da", "et", "fi", "gl", "no", "nn", "ro", "sv", "vi", "id", "cs", "sk", "hu", "xh", "zu", "sr"],
  cyrillic: ["ru", "uk", "sr", "bg", "mk", "be", "kk", "ky", "mn", "tg"],
  greek: ["el"],
  arabic: ["ar", "fa", "ur"],
  hebrew: ["he"],
  devanagari: ["hi", "mr"],
  thai: ["th"],
  hangul: ["ko"],
  kana: ["ja"],
  han: ["zh", "ja", "yue"],
};

// Only scripts that map to a single common language get a decisive fallback;
// Latin and Han are ambiguous, so a mismatch there falls back to English.
const SCRIPT_DEFAULT: Partial<Record<Script, string>> = {
  cyrillic: "ru", kana: "ja", hangul: "ko", greek: "el",
  arabic: "ar", hebrew: "he", devanagari: "hi", thai: "th",
};

function countScript(text: string, re: RegExp): number {
  let count = 0;
  for (const _ of text.matchAll(re)) count += 1;
  return count;
}

// The dominant script of the transcript, or null when it is mixed/unclear.
// Kana and hangul are decisive even as a minority: they identify ja/ko, while
// Han alone is shared by Chinese and Japanese.
export function detectScript(text: string): Script | null {
  if (countScript(text, /\p{Script=Hiragana}|\p{Script=Katakana}/gu) > 0) return "kana";
  if (countScript(text, /\p{Script=Hangul}/gu) > 0) return "hangul";
  let total = 0;
  let best: Script | null = null;
  let bestCount = 0;
  const counters: Array<[Script, RegExp]> = [
    ["latin", /\p{Script=Latin}/gu],
    ["cyrillic", /\p{Script=Cyrillic}/gu],
    ["greek", /\p{Script=Greek}/gu],
    ["arabic", /\p{Script=Arabic}/gu],
    ["hebrew", /\p{Script=Hebrew}/gu],
    ["devanagari", /\p{Script=Devanagari}/gu],
    ["thai", /\p{Script=Thai}/gu],
    ["han", /\p{Script=Han}/gu],
  ];
  for (const [script, re] of counters) {
    const count = countScript(text, re);
    total += count;
    if (count > bestCount) {
      best = script;
      bestCount = count;
    }
  }
  return best && total > 0 && bestCount / total >= 0.6 ? best : null;
}

export function scriptLanguage(text: string): string | null {
  const script = detectScript(text);
  return script ? SCRIPT_DEFAULT[script] ?? null : null;
}

export type LanguageDecision = {
  code: string;
  accepted: boolean;
  reason: "detected" | "script" | "unsupported" | "fallback";
};

// True when either TTS provider can synthesize the language. Gemini accepts any
// language we can name; AAI TTS-1 is limited to its six-code list.
export function canSpeakLanguage(code: string | null): boolean {
  if (!code) return false;
  return isAaiTtsLanguage(code) || code in LANGUAGE_NAMES;
}

// The caller's words are authoritative: a detected label whose script
// contradicts the transcript is replaced by the script's language, or English
// when the script alone cannot identify one. Confidence is logged, never a veto.
// `supportedCodes` stays the shared agent.languageCodes set. When `adapter` is
// given, its `canSpeak` capability is checked in addition to canSpeakLanguage.
export function chooseLanguage(
  previous: string,
  detected: string | null,
  defaultCode: string,
  supportedCodes: string[] = [],
  transcript = "",
  adapter?: TtsAdapter | null,
): LanguageDecision {
  let code = detected ?? (previous || defaultCode);
  let reason: LanguageDecision["reason"] = detected ? "detected" : "fallback";
  if (detected) {
    const script = detectScript(transcript);
    if (script && !SCRIPT_LANGUAGES[script].includes(detected)) {
      const preferred = SCRIPT_DEFAULT[script];
      code = preferred && (supportedCodes.length === 0 || supportedCodes.includes(preferred))
        ? preferred
        : "en";
      reason = "script";
    }
  }
  const supported = supportedCodes.length === 0 || code === "en" || supportedCodes.includes(code);
  // `canSpeakLanguage` is unchanged; an adapter's `canSpeak` is checked in
  // addition to it, never weakening the current checks.
  if (!speakable(adapter, code) || !supported) {
    return { code: "en", accepted: false, reason: "unsupported" };
  }
  return { code, accepted: reason !== "fallback", reason };
}

function speakable(adapter: TtsAdapter | null | undefined, code: string): boolean {
  if (canSpeakLanguage(code)) return true;
  return adapter ? adapter.capabilities.canSpeak(code) : false;
}

// The language the greeting is spoken in before the caller says anything.
// A single configured language is a strong hint; otherwise start in English.
export function greetingLanguage(languageCodes: string[]): string {
  return languageCodes.length === 1 ? languageCodes[0] : "en";
}

// Shared answer-language derivation. Run on the FIRST LLM sentence (not the
// full answer). Script detection: a decisive non-Latin script overrides the
// route language; ambiguous Latin / unclear script keeps `routeLanguage`.
// `routeLanguage` itself is unchanged; this returns a separate answer code.
// Unsupported (not speakable, or not in `supportedCodes`) -> English.
// `supportedCodes` stays the shared agent.languageCodes set.
// `adapter` (pipeline 1 guard): the answer must be speakable by the pinned
// TTS adapter, not merely a language we can name — otherwise the voice reads
// foreign text as garbage. No adapter / Gemini (`canSpeak` always true) keeps
// today's behavior exactly.
export function answerLanguage(
  firstSentence: string,
  routeLanguage: string,
  supportedCodes: string[] = [],
  adapter?: TtsAdapter | null,
): string {
  const route = routeLanguage || "en";
  const script = detectScript(firstSentence);
  // Latin and Han are ambiguous; only a decisive non-Latin script can override
  // the route, and only toward the script's canonical language. Keep `route`
  // when it already belongs to that script.
  let detected: string | null = null;
  if (script && script !== "latin" && !SCRIPT_LANGUAGES[script].includes(route)) {
    detected = SCRIPT_DEFAULT[script] ?? null;
  }
  const chosen = chooseLanguage(route, detected, route, supportedCodes, firstSentence).code;
  if (adapter && !adapter.capabilities.canSpeak(chosen)) return "en";
  return chosen;
}

// Reply languages the pinned TTS pipeline can actually speak (pipeline 1 only:
// Gemini/auto returns []). Intersected with the agent's conversation languages;
// an empty intersection degrades to English.
export function answerSupportedLanguages(
  adapter?: TtsAdapter | null,
  agentLanguageCodes: string[] = [],
): string[] {
  if (!adapter || adapter.capabilities.languageMode !== "pinned") return [];
  const speakableCodes = AAI_TTS_LANGUAGES.filter((code) => adapter.capabilities.canSpeak(code));
  if (agentLanguageCodes.length === 0) return [...speakableCodes];
  const both = speakableCodes.filter((code) => agentLanguageCodes.includes(code));
  return both.length > 0 ? both : ["en"];
}

// Per-adapter language capability. `pinned` (AssemblyAI) fixes one language
// per session and falls back to English; `auto` (Gemini) detects from text;
// `param` passes the language name through. Unknown/null source keeps the
// existing provider-based behavior.
export function ttsLanguageFor(
  source: TtsProvider | TtsAdapter | null,
  code: string,
): { language: string; fellBack: boolean } {
  const iso = code === "english" ? "en" : code;
  const adapter = typeof source === "object" && source !== null ? source : null;
  const provider = adapter ? adapter.capabilities.provider : (source as TtsProvider | null);
  const languageMode: LanguageMode = adapter
    ? adapter.capabilities.languageMode
    : provider === "gemini" ? "auto" : "pinned";

  if (languageMode === "auto" || languageMode === "param") {
    return { language: languageName(iso), fellBack: false };
  }
  // pinned
  const canSpeak = adapter ? adapter.capabilities.canSpeak(iso) : isAaiTtsLanguage(iso);
  if (canSpeak && AAI_LANGUAGE_NAMES[iso]) return { language: AAI_LANGUAGE_NAMES[iso], fellBack: false };
  return { language: AAI_LANGUAGE_NAMES.en, fellBack: true };
}

// Explicit agent voice wins when it belongs to the provider/pipeline; otherwise
// pick a native voice for the reply language. Accepts a provider or adapter.
export function ttsVoiceFor(
  source: TtsProvider | TtsAdapter,
  agentVoice: string | null,
  code: string,
): string {
  const adapter = typeof source === "object" ? source : null;
  const provider: TtsProvider = adapter ? adapter.capabilities.provider : (source as TtsProvider);
  const explicit = agentVoice ? normalizeVoice(provider, agentVoice) : null;
  if (explicit) {
    const known = adapter
      ? adapter.capabilities.voices.some((v) => v.id === explicit)
      : isValidVoice(provider, explicit);
    if (known) return explicit;
  }
  if (adapter) return adapter.capabilities.defaultVoice(code);
  return defaultVoice(provider, code);
}

// Per-pipeline voice: `agent.ttsVoices[pipelineId] ?? null`; `ttsVoices` is read, never written.
export type PipelineVoiceSource = {
  ttsVoices?: TtsVoiceMap | null;
};

export function resolvePipelineVoice(agent: PipelineVoiceSource, pipelineId: string): string | null {
  return agent.ttsVoices?.[pipelineId] ?? null;
}
