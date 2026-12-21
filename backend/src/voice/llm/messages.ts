import { languageName } from "../language.js";
import { aaiPipeline } from "../pipelines/aai/index.js";
import { geminiPipeline } from "../pipelines/custom/gemini/index.js";
import { sharedInstructions, stripLanguageDirectives, type SharedInstructionOpts } from "../shared/instructions/index.js";
import type { ChatMessage } from "./chat.js";

export const MAX_HISTORY_MESSAGES = 30;
const MAX_HISTORY_CHARS = 8000;

/** Cap in-memory history: greeting (index 0) + newest MAX_HISTORY_MESSAGES. */
export function trimHistory(history: ChatMessage[]): ChatMessage[] {
  if (history.length <= MAX_HISTORY_MESSAGES + 1) return history;
  return [history[0], ...history.slice(-MAX_HISTORY_MESSAGES)];
}

function localClock(now: Date, timeZone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
  } catch {
    // Unknown timezone: fall back to the UTC clock only.
    return null;
  }
}

export function buildMessages(
  systemPrompt: string,
  history: ChatMessage[],
  languageCode: string,
  now: Date = new Date(),
  opts?: {
    supportedCodes?: string[];
    // Pipeline-1 output contract: reply languages the pinned TTS adapter can speak.
    // Non-empty switches the instruction to translate-to-supported mode.
    answerLanguages?: string[];
    // Fallback reply language when the caller's language is unsupported (default en).
    answerFallbackLanguage?: string;
    // Business IANA timezone; adds a local-clock line next to the UTC one.
    businessTimeZone?: string;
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
  const target = languageName(languageCode);
  const fallbackName = languageName(opts?.answerFallbackLanguage ?? "en");
  const answerLanguages = opts?.answerLanguages ?? [];
  const answerMode = answerLanguages.length > 0;
  const codes = (answerMode ? answerLanguages : opts?.supportedCodes ?? []).map((code) => code.toLowerCase());
  const supportedList = codes.length === 0
    ? "all languages detected by speech-to-text"
    : [...codes.map(languageName), ...(codes.includes("en") ? [] : ["English"])].join(", ");
  const instructionOpts: SharedInstructionOpts = { answerMode, fallbackName, target, supportedList };
  // Select by languageMode from the pipeline descriptors: pinned -> aai, auto -> gemini.
  const pipeline = answerMode ? aaiPipeline : geminiPipeline;
  const shared = sharedInstructions(instructionOpts);
  const specific = pipeline.instructions(instructionOpts);
  const sentences = [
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
  const local = opts?.businessTimeZone ? localClock(now, opts.businessTimeZone) : null;
  const clocks = local
    ? `${clock}\nCurrent business local date/time (${opts!.businessTimeZone}): ${local}.`
    : clock;
  // Gemini 3.x: specific instructions belong at the end of the prompt, after
  // context such as the clock. History messages follow, so this is the last
  // system text the model reads before the caller's turn.
  const content = [cleanPrompt, clocks, instruction].filter(Boolean).join("\n\n");
  return [
    { role: "system", content },
    ...selected,
  ];
}
