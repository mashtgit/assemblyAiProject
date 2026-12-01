// Cartesia TTS verify — STUB (not implemented). Fails honestly; never fake audio.

import type { VerifyTtsOpts } from "../../verify.js";

export async function verifyCartesiaTts(_opts: VerifyTtsOpts): Promise<void> {
  throw new Error("Cartesia TTS is not implemented");
}
