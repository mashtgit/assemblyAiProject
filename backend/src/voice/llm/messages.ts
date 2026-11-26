import { languageName } from "../language.js";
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
  const language = languageName(languageCode);
  const instruction = `The caller is speaking ${language}. Reply in ${language}. Never claim you only speak one language; you can reply in any language.`;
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
