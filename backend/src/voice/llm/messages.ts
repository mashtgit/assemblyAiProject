import { LANGUAGE_NAMES, languageName } from "../language.js";
import type { ChatMessage } from "./chat.js";

const MAX_HISTORY_MESSAGES = 30;
const MAX_HISTORY_CHARS = 8000;

// A tenant's system prompt may already tell the model to mirror the caller's
// language. That competes with the authoritative instruction added below, so
// drop such lines and keep exactly one language directive.
const LANGUAGE_DIRECTIVE =
  /\b(?:respond|reply|answer|speak|speaking)\b[^\n]{0,40}?\bin\s+(?:the\s+)?(?:same\s+|client'?s\s+|caller'?s\s+|user'?s\s+|their\s+)?language\b|\b(?:client|caller|user)(?:'s)?\s+language\b|\b(?:caller|client)\b[^\n]{0,40}?\bspeaking\b/i;

export function buildMessages(
  systemPrompt: string,
  history: ChatMessage[],
  languageCode: string,
  now: Date = new Date(),
  opts?: {
    detectedCode?: string | null;
    supportedCodes?: string[];
    // Pipeline-1 output contract: reply languages the pinned TTS adapter can speak.
    // Non-empty switches the instruction to translate-to-supported mode.
    answerLanguages?: string[];
    // Fallback reply language when the caller's language is unsupported (default en).
    answerFallbackLanguage?: string;
  },
): ChatMessage[] {
  const selected: ChatMessage[] = [];
  let remaining = MAX_HISTORY_CHARS;
  for (let index = history.length - 1; index >= 0 && selected.length < MAX_HISTORY_MESSAGES && remaining > 0; index -= 1) {
    const message = history[index];
    const content = message.content.length > remaining
      ? message.content.slice(-remaining)
      : message.content;
    selected.unshift({ ...message, content });
    remaining -= content.length;
  }
  const cleanPrompt = systemPrompt.split("\n").filter((line) => !LANGUAGE_DIRECTIVE.test(line)).join("\n").trim();
  // A label outside the known set (e.g. "xx") must not be reported as English.
  const detected = opts?.detectedCode && opts.detectedCode in LANGUAGE_NAMES
    ? languageName(opts.detectedCode)
    : null;
  const target = languageName(languageCode);
  const fallbackName = languageName(opts?.answerFallbackLanguage ?? "en");
  const answerLanguages = opts?.answerLanguages ?? [];
  const answerMode = answerLanguages.length > 0;
  const codes = (answerMode ? answerLanguages : opts?.supportedCodes ?? []).map((code) => code.toLowerCase());
  const supportedList = codes.length === 0
    ? "all languages detected by speech-to-text"
    : [...codes.map(languageName), ...(codes.includes("en") ? [] : ["English"])].join(", ");
  const sentences = [
    detected
      ? `The speech-to-text hint for the caller's last message is ${detected}; it may be wrong. Trust the caller's actual words over the hint.`
      : "No speech-to-text language hint was available; judge the caller's language from their words.",
    // Pipeline 1 (pinned TTS): the voice cannot speak the caller's language, so the
    // model must translate into a supported one instead of mirroring the caller.
    answerMode
      ? `Reply ONLY in one of: ${supportedList}. If the caller speaks anything else, reply in ${fallbackName} in that language; translate their meaning instead of using their language.`
      : "Reply in the language the caller actually used in their last message.",
    `If that language is unclear, reply in ${answerMode ? fallbackName : target}.`,
    `Supported reply languages: ${supportedList}.`,
    `If the caller's last message is clearly in a language outside the supported set, reply in ${answerMode ? fallbackName : "English"}.`,
    "If the words look garbled or you cannot understand the meaning, ask the caller to repeat or clarify instead of guessing.",
    "Keep spoken replies concise — usually one or two sentences — and expand only when the caller asks for detail.",
    answerMode
      ? "You can reply in any of the supported listed languages."
      : "Never claim you only speak one language; you can reply in any language.",
    // pipeline 1: declare the actual reply language up front so the pinned TTS
    // session can be opened on it before any text is spoken.
    ...(answerMode
      ? [
          "Start your reply with the language tag for the language you use: [en], [es], [de], [fr], [it] or [pt].",
          "Put the tag first, before any words.",
        ]
      : []),
  ];
  const instruction = sentences.join(" ");
  const clock = `Current UTC date/time: ${now.toISOString()}.`;
  // Gemini 3.x: specific instructions belong at the end of the prompt, after
  // context such as the clock. History messages follow, so this is the last
  // system text the model reads before the caller's turn.
  const content = [cleanPrompt, clock, instruction].filter(Boolean).join("\n\n");
  return [
    { role: "system", content },
    ...selected,
  ];
}
