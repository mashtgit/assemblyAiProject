// Grok TTS verify — STUB (not implemented). Fails honestly; never fake audio.

import type { VerifyTtsOpts } from "../../verify.js";

export async function verifyGrokTts(_opts: VerifyTtsOpts): Promise<void> {
  throw new Error("Grok TTS is not implemented");
}
