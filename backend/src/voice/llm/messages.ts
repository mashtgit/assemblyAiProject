import { LANGUAGE_NAMES, languageName } from "../language.js";
import { aaiPipeline } from "../pipelines/aai/index.js";
import { geminiPipeline } from "../pipelines/custom/gemini/index.js";
import { sharedInstructions, stripLanguageDirectives, type SharedInstructionOpts } from "../shared/instructions/index.js";
import type { ChatMessage } from "./chat.js";

const MAX_HISTORY_MESSAGES = 30;
const MAX_HISTORY_CHARS = 8000;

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
  const cleanPrompt = stripLanguageDirectives(systemPrompt);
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
  const instructionOpts: SharedInstructionOpts = { detected, answerMode, fallbackName, target, supportedList };
  // Select by languageMode from the pipeline descriptors: pinned -> aai, auto -> gemini.
  const pipeline = answerMode ? aaiPipeline : geminiPipeline;
  const shared = sharedInstructions(instructionOpts);
  const specific = pipeline.instructions(instructionOpts);
  const sentences = [
    shared.hint,
    specific.replyRule,
    shared.unclear,
    shared.supported,
    shared.outside,
    shared.garbled,
    shared.concise,
    specific.capability,
    ...specific.tags,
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
