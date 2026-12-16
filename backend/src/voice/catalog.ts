// Static TTS catalog: provider → allowed models + voices. The DB registry
// (TtsConfig) holds the platform rows; voice names are validated here.

export type TtsProvider = "assemblyai" | "gemini" | "grok" | "cartesia";
export type VoiceInfo = { id: string; name: string; gender: "female" | "male" | "neutral" };
import type { TtsVoiceMap } from "./tts/shared/contract.js";

// Prisma Json `ttsVoices` -> per-pipeline voice map; read-only, junk ignored.
export function readTtsVoices(raw: unknown): TtsVoiceMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: TtsVoiceMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === null) out[k] = null;
    else if (typeof v === "string") out[k] = v;
  }
  return out;
}

// grok/cartesia are contract stubs: registered so the pipeline type is stable,
// with no models or voices until their adapters land.
export const TTS_MODELS: Record<TtsProvider, string[]> = {
  assemblyai: ["assemblyai-tts-1"],
  gemini: ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"],
  grok: [],
  cartesia: [],
};

// AssemblyAI TTS-1 speaks these six languages; `language` is fixed per WS session.
export const AAI_TTS_LANGUAGES = ["en", "es", "de", "fr", "it", "pt"] as const;
export const AAI_LANGUAGE_NAMES: Record<string, string> = {
  en: "english", es: "spanish", de: "german", fr: "french", it: "italian", pt: "portuguese",
};

const aai = (id: string, name: string, gender: VoiceInfo["gender"]): VoiceInfo => ({ id: `aai-${id}`, name, gender });

export const AAI_VOICES: VoiceInfo[] = [
  aai("alba", "Alba", "female"),
  aai("eve", "Eve", "female"),
  aai("george", "George", "male"),
  aai("jane", "Jane", "female"),
  aai("jean", "Jean", "female"),
  aai("mary", "Mary", "female"),
  aai("michael", "Michael", "male"),
  aai("anna", "Anna", "female"),
  aai("charles", "Charles", "male"),
  aai("paul", "Paul", "male"),
  aai("vera", "Vera", "female"),
  aai("giovanni", "Giovanni", "male"),
  aai("lola", "Lola", "female"),
  aai("klausjurgen", "Klaus-Jürgen", "male"), // legacy name "juergen" maps here
  aai("rafael", "Rafael", "male"),
  aai("estelle", "Estelle", "female"),
  // language-native defaults
  aai("kyla", "Kyla", "female"),
  aai("giada", "Giada", "female"),
  aai("antonioluis", "Antonio Luis", "male"),
  aai("magdalena", "Magdalena", "female"),
  aai("donatien", "Donatien", "male"),
  aai("nelson", "Nelson", "male"),
];

// Gemini prebuilt voices (identity only; language is auto-detected server-side).
export const GEMINI_VOICES: VoiceInfo[] = [
  { id: "Zephyr", name: "Zephyr", gender: "female" },
  { id: "Puck", name: "Puck", gender: "male" },
  { id: "Charon", name: "Charon", gender: "male" },
  { id: "Kore", name: "Kore", gender: "female" },
  { id: "Fenrir", name: "Fenrir", gender: "male" },
  { id: "Leda", name: "Leda", gender: "female" },
  { id: "Orus", name: "Orus", gender: "male" },
  { id: "Aoede", name: "Aoede", gender: "female" },
  { id: "Callirrhoe", name: "Callirrhoe", gender: "female" },
  { id: "Autonoe", name: "Autonoe", gender: "female" },
  { id: "Enceladus", name: "Enceladus", gender: "male" },
  { id: "Iapetus", name: "Iapetus", gender: "male" },
  { id: "Umbriel", name: "Umbriel", gender: "male" },
  { id: "Algieba", name: "Algieba", gender: "male" },
  { id: "Despina", name: "Despina", gender: "female" },
  { id: "Erinome", name: "Erinome", gender: "female" },
  { id: "Algenib", name: "Algenib", gender: "male" },
  { id: "Rasalgethi", name: "Rasalgethi", gender: "male" },
  { id: "Laomedeia", name: "Laomedeia", gender: "female" },
  { id: "Achernar", name: "Achernar", gender: "female" },
  { id: "Alnilam", name: "Alnilam", gender: "male" },
  { id: "Schedar", name: "Schedar", gender: "male" },
  { id: "Gacrux", name: "Gacrux", gender: "female" },
  { id: "Pulcherrima", name: "Pulcherrima", gender: "female" },
  { id: "Achird", name: "Achird", gender: "male" },
  { id: "Zubenelgenubi", name: "Zubenelgenubi", gender: "male" },
  { id: "Vindemiatrix", name: "Vindemiatrix", gender: "female" },
  { id: "Sadachbia", name: "Sadachbia", gender: "male" },
  { id: "Sadaltager", name: "Sadaltager", gender: "male" },
  { id: "Sulafat", name: "Sulafat", gender: "female" },
];

export const DEFAULT_GEMINI_VOICE = "Kore";

export const DEFAULT_AAI_VOICE_BY_LANGUAGE: Record<string, string> = {
  en: "aai-kyla",
  it: "aai-giada",
  es: "aai-antonioluis",
  de: "aai-magdalena",
  fr: "aai-donatien",
  pt: "aai-nelson",
};

export function getVoices(provider: TtsProvider): VoiceInfo[] {
  if (provider === "assemblyai") return AAI_VOICES;
  if (provider === "gemini") return GEMINI_VOICES;
  return [];
}

export function isValidVoice(provider: TtsProvider, voice: string): boolean {
  return getVoices(provider).some((v) => v.id === voice);
}

// Legacy agents store bare AssemblyAI names ("alba", "juergen"); the cascade
// speaks only "aai-*" ids. Accept both on input and store the canonical id.
const LEGACY_VOICE_ALIASES: Record<string, string> = { juergen: "aai-klausjurgen" };

export function normalizeVoice(provider: TtsProvider, voice: string): string | null {
  if (provider === "gemini") return isValidVoice("gemini", voice) ? voice : null;
  if (provider !== "assemblyai") return null;
  if (isValidVoice("assemblyai", voice)) return voice;
  const aliased = LEGACY_VOICE_ALIASES[voice] ?? `aai-${voice}`;
  return isValidVoice("assemblyai", aliased) ? aliased : null;
}

export function defaultVoice(provider: TtsProvider, language: string): string {
  if (provider === "gemini") return DEFAULT_GEMINI_VOICE;
  if (provider !== "assemblyai") return "";
  return DEFAULT_AAI_VOICE_BY_LANGUAGE[language] ?? AAI_VOICES[0].id;
}

export function isAaiTtsLanguage(code: string): boolean {
  return (AAI_TTS_LANGUAGES as readonly string[]).includes(code);
}

export function isTtsProvider(value: string): value is TtsProvider {
  return value === "assemblyai" || value === "gemini" || value === "grok" || value === "cartesia";
}
