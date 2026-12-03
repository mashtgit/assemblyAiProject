import type { PipelineInstructions, SharedInstructionOpts } from "../../shared/instructions/index.js";

// Pipeline 1: the pinned AssemblyAI TTS adapter cannot speak every caller
// language, so the model translates into a supported one and declares it up
// front with a leading [xx] tag for the bridge to open the pinned session.
export function aaiInstructions(opts: SharedInstructionOpts): PipelineInstructions {
  return {
    replyRule: `Reply ONLY in one of: ${opts.supportedList}. If the caller speaks anything else, reply in ${opts.fallbackName} in that language; translate their meaning instead of using their language.`,
    capability: "You can reply in any of the supported listed languages.",
    tags: [
      "Start your reply with the language tag for the language you use: [en], [es], [de], [fr], [it] or [pt].",
      "Put the tag first, before any words.",
    ],
  };
}
