import type WebSocket from "ws";
import { openAaiTts } from "./aaiTts.js";

// Publish-time TTS probe: a provider that rejects at call time hangs up the
// caller before any greeting, so activation must surface that failure loudly.

const GEMINI_TTS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

export type VerifyTtsOpts = {
  provider: "assemblyai" | "gemini";
  modelId: string;
  voice: string;
  language: string;
  apiKey: string;
  aaiHost: string;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
};

export async function verifyTtsAccess(opts: VerifyTtsOpts): Promise<void> {
  if (opts.provider === "gemini") {
    let res: Response;
    try {
      res = await (opts.fetchImpl ?? fetch)(GEMINI_TTS_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": opts.apiKey },
        body: JSON.stringify({
          model: opts.modelId,
          input: [{ type: "user_input", content: [{ type: "text", text: "ok" }] }],
          response_format: { type: "audio", mime_type: "audio/mulaw", sample_rate: 8000 },
          generation_config: { speech_config: [{ voice: opts.voice }] },
          stream: true,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new Error(
        `Gemini TTS probe for model "${opts.modelId}" failed to reach ${GEMINI_TTS_URL}: ${String((err as Error)?.message ?? err)}`,
      );
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(
        `Gemini TTS probe for model "${opts.modelId}" failed (HTTP ${res.status}: ${txt.slice(0, 200)}). ` +
          `Check GEMINI_PLATFORM_API and access to this TTS model; the agent would otherwise be mute on calls.`,
      );
    }
    if (res.body) await res.body.cancel().catch(() => {}); // don't leave a streaming socket open
    return;
  }

  let session: Awaited<ReturnType<typeof openAaiTts>>;
  try {
    session = await openAaiTts({
      host: opts.aaiHost,
      apiKey: opts.apiKey,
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
