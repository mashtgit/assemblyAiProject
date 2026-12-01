// Publish-time probe for the AssemblyAI TTS-1 pipeline: open a real session
// with the runtime's voice/language and immediately Terminate.

import { openAaiTts } from "./aaiTts.js";
import type { VerifyTtsOpts } from "../../verify.js";

export async function verifyAaiTts(opts: VerifyTtsOpts): Promise<void> {
  let session: Awaited<ReturnType<typeof openAaiTts>>;
  try {
    session = await openAaiTts({
      host: opts.aaiHost,
      apiKey: opts.apiKey ?? "",
      voice: opts.voice,
      language: opts.language,
      onAudio: () => {},
      WebSocketImpl: opts.WebSocketImpl,
    });
  } catch (err) {
    throw new Error(
      `AssemblyAI TTS probe for voice "${opts.voice}" (${opts.language}) on ${opts.aaiHost} failed: ` +
        `${String((err as Error)?.message ?? err)}. ` +
        `Check ASSEMBLYAI_API_KEY and the voice/language config; the agent would otherwise be mute on calls.`,
    );
  }
  session.close(); // sends Terminate — never leave a billable TTS session open
}
