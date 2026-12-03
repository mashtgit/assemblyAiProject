import type { PipelineInstructions, SharedInstructionOpts } from "../../../shared/instructions/index.js";

// Pipeline 2: custom TTS has no language pin, so the model mirrors the caller
// and the adapter speaks whatever text the model wrote.
export function geminiInstructions(_opts: SharedInstructionOpts): PipelineInstructions {
  return {
    replyRule: "Reply in the language the caller actually used in their last message.",
    capability: "Never claim you only speak one language; you can reply in any language.",
    tags: [],
  };
}
