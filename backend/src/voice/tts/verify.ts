// Publish-time TTS probe: a provider that rejects at call time hangs up the
// caller before any greeting, so activation must surface that failure loudly.
// Delegates to per-pipeline verify; no cross-provider logic.

import type WebSocket from "ws";
import type { TtsProvider } from "../catalog.js";
import type { TtsAdapter } from "./shared/contract.js";
import { getAdapter } from "./registry.js";
import { openAaiTts } from "./pipelines/assemblyai-tts-1/index.js";
import { openGeminiTts, geminiStreamError, type GeminiTtsError } from "./pipelines/gemini-tts/index.js";

const GEMINI_TTS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

export type VerifyTtsOpts = {
  provider: TtsProvider;
  modelId: string;
  voice: string;
  language: string;
  apiKey?: string;
  aaiHost: string;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  // Gemini Enterprise (Vertex AI) service-account mode — no API key.
  credentials?: { client_email: string; private_key: string };
  projectId?: string;
  location?: string;
};

async function verifyAaiTts(opts: VerifyTtsOpts): Promise<void> {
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

async function verifyGeminiVertex(opts: VerifyTtsOpts): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let done = false;
    let session: ReturnType<typeof openGeminiTts>;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        session.close();
      } catch {
        /* already closed */
      }
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(
      () => finish(new Error(`Gemini TTS probe for model "${opts.modelId}" timed out`)),
      15_000,
    );
    timer.unref?.();
    session = openGeminiTts({
      credentials: opts.credentials,
      projectId: opts.projectId,
      location: opts.location,
      model: opts.modelId,
      voice: opts.voice,
      onAudio: () => finish(),
      onError: (err) =>
        finish(new Error(
          `Gemini TTS probe for model "${opts.modelId}" failed: ${err.message}. ` +
            `Check GEMINI_PLATFORM_API service account + aiplatform access; the agent would otherwise be mute on calls.`,
        )),
    });
    session.speak("ok");
  });
}

async function verifyGeminiDirect(opts: VerifyTtsOpts): Promise<void> {
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(GEMINI_TTS_URL, {
      method: "POST",
      headers: { "content-type": "application/json", ...(opts.apiKey ? { "x-goog-api-key": opts.apiKey } : {}) },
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
  if (!res.body) {
    throw new Error(
      `Gemini TTS probe for model "${opts.modelId}" returned no usable body. ` +
        `Check GEMINI_PLATFORM_API and access to this TTS model; the agent would otherwise be mute on calls.`,
    );
  }
  // HTTP 200 is not enough: an error/no-audio stream mutes the agent at call
  // time just as surely as a rejected request. Inspect the events themselves.
  let sawAudio = false;
  let streamError: string | null = null;
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let sep: number;
      while ((sep = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, sep).trim();
        buf = buf.slice(sep + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let evt: { event_type?: string; delta?: { type?: string; data?: string } };
        try {
          evt = JSON.parse(data);
        } catch {
          continue;
        }
        streamError = geminiStreamError(evt as Record<string, unknown>);
        if (streamError) break;
        if (evt.event_type === "step.delta" && evt.delta?.type === "audio" && evt.delta.data) sawAudio = true;
      }
      if (streamError) break;
    }
  } catch (err) {
    throw new Error(
      `Gemini TTS probe for model "${opts.modelId}" failed while reading the TTS stream: ` +
        `${String((err as Error)?.message ?? err)}`,
    );
  } finally {
    await res.body.cancel().catch(() => {}); // never leave a streaming socket open
  }
  if (streamError) {
    throw new Error(
      `Gemini TTS probe for model "${opts.modelId}" returned an error event: ${streamError}. ` +
        `Check GEMINI_PLATFORM_API and access to this TTS model; the agent would otherwise be mute on calls.`,
    );
  }
  if (!sawAudio) {
    throw new Error(
      `Gemini TTS probe for model "${opts.modelId}" returned no audio. ` +
        `Check GEMINI_PLATFORM_API and access to this TTS model; the agent would otherwise be mute on calls.`,
    );
  }
}

export async function verifyTtsAccess(opts: VerifyTtsOpts): Promise<void> {
  const adapter = getAdapter(opts.provider);

  // Stub providers: fail immediately — they're not usable.
  if (!adapter.capabilities.implemented) {
    throw new Error(`${opts.provider} TTS is not implemented`);
  }

  switch (opts.provider) {
    case "assemblyai":
      await verifyAaiTts(opts);
      return;
    case "gemini":
      // Service-account (no API key): probe Gemini Enterprise generateContent.
      if (opts.credentials && opts.projectId) {
        await verifyGeminiVertex(opts);
        return;
      }
      await verifyGeminiDirect(opts);
      return;
    default:
      // Should not reach here: getAdapter only returns known providers.
      throw new Error(`No verify implementation for provider "${opts.provider}"`);
  }
}