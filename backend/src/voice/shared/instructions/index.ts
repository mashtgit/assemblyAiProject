// A tenant's system prompt may already tell the model to mirror the caller's
// language. That competes with the authoritative instruction added below, so
// drop such lines and keep exactly one language directive.
const LANGUAGE_DIRECTIVE =
  /\b(?:respond|reply|answer|speak|speaking)\b[^\n]{0,40}?\bin\s+(?:the\s+)?(?:same\s+|client'?s\s+|caller'?s\s+|user'?s\s+|their\s+)?language\b|\b(?:client|caller|user)(?:'s)?\s+language\b|\b(?:caller|client)\b[^\n]{0,40}?\bspeaking\b/i;

export function stripLanguageDirectives(systemPrompt: string): string {
  return systemPrompt.split("\n").filter((line) => !LANGUAGE_DIRECTIVE.test(line)).join("\n").trim();
}

export type SharedInstructionOpts = {
  detected: string | null;
  answerMode: boolean;
  fallbackName: string;
  target: string;
  supportedList: string;
};

export type PipelineInstructions = {
  replyRule: string;
  capability: string;
  tags: string[];
};

// Sentences shared by every pipeline. Kept as named slots because the pipeline
// reply rule and capability text sit between them in the system message.
export function sharedInstructions(opts: SharedInstructionOpts) {
  return {
    hint: opts.detected
      ? `The speech-to-text hint for the caller's last message is ${opts.detected}; it may be wrong. Trust the caller's actual words over the hint.`
      : "No speech-to-text language hint was available; judge the caller's language from their words.",
    unclear: `If that language is unclear, reply in ${opts.answerMode ? opts.fallbackName : opts.target}.`,
    supported: `Supported reply languages: ${opts.supportedList}.`,
    outside: `If the caller's last message is clearly in a language outside the supported set, reply in ${opts.answerMode ? opts.fallbackName : "English"}.`,
    garbled: "If the words look garbled or you cannot understand the meaning, ask the caller to repeat or clarify instead of guessing.",
    concise: "Keep spoken replies concise — usually one or two sentences — and expand only when the caller asks for detail.",
  };
}
