import { languageName } from "../language.js";
import type { ChatMessage } from "./chat.js";

const MAX_HISTORY_MESSAGES = 20;
const MAX_HISTORY_CHARS = 6000;

export function buildMessages(
  systemPrompt: string,
  history: ChatMessage[],
  languageCode: string,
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
  const language = languageName(languageCode);
  return [
    {
      role: "system",
      content: `${systemPrompt}\n\nThe caller is speaking ${language}. Reply in ${language}.`,
    },
    ...selected,
  ];
}
