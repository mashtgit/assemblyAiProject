// CallMax platform Gemini TTS.
//
// Two providers, one output contract (base64 μ-law 8 kHz mono -> Twilio):
//
//   A) Gemini Enterprise Agent Platform (Vertex AI) — service account, NO API key.
//      `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`.
//      POST https://aiplatform.googleapis.com/v1/projects/{p}/locations/global/
//           publishers/google/models/{model}:streamGenerateContent?alt=sse
//      Authorization: Bearer <OAuth2 cloud-platform token from GEMINI_PLATFORM_API SA JSON>
//      generationConfig.responseModalities=["AUDIO"], speechConfig.voiceConfig.voice,
//      responseFormat=[{audio:{mimeType:"AUDIO_MULAW"}}]  (G.711 μ-law, 8 kHz, mono)
//      audio in candidates[].content.parts[].inlineData.data (base64).
//      generateContent AND streamGenerateContent supported; `interactions` NOT supported.
//
//   B) Gemini API (generativelanguage) legacy — `x-goog-api-key`, `interactions`.
//      Kept for backward compatibility only; NOT Vertex. One HTTP request per sentence.
//
// GEMINI_PLATFORM_API env var: service-account JSON string (A) or bare API key (B).

import { GoogleAuth, type AuthClient } from "google-auth-library";

export type GeminiTts = {
  speak(text: string): void;
  whenIdle(): Promise<void>;
  cancel(): void;
  close(): void;
};

function retryAfterFromHeader(value: string | null): number | null {
  const seconds = value ? Number(value.trim()) : NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

function retryAfterFromBody(body: string): number | null {
  const match = /retry\s+in\s+(\d+(?:\.\d+)?)\s*s/i.exec(body);
  return match ? Number(match[1]) * 1000 : null;
}

export class GeminiTtsError extends Error {
  readonly retryAfterMs: number | null;

  constructor(
    public readonly status: number,
    public readonly body: string,
    retryAfterMs: number | null = null,
  ) {
    super(`Gemini TTS ${status}: ${body.slice(0, 200)}`);
    this.name = "GeminiTtsError";
    this.retryAfterMs = retryAfterMs ?? retryAfterFromBody(body);
  }
}

// Gemini error events have no single fixed schema — recognize any error-tagged
// event and surface the most useful message/code from the common shapes.
export function geminiStreamError(evt: Record<string, unknown>): string | null {
  if (evt.error != null && typeof evt.error === "object") {
    const error = evt.error as { code?: unknown; message?: unknown };
    return String(error.message ?? error.code ?? "Gemini TTS error");
  }
  if (!String(evt.event_type ?? "").toLowerCase().includes("error")) return null;
  const error = evt.error as { code?: unknown; message?: unknown } | undefined;
  return String(error?.message ?? evt.message ?? error?.code ?? evt.code ?? evt.event_type ?? "Gemini TTS error");
}

export type GeminiTtsOpts = {
  // Service account credentials from GEMINI_PLATFORM_API -> Gemini Enterprise (Vertex), no API key.
  credentials?: {
    client_email: string;
    private_key: string;
  };
  projectId?: string;
  // Bare API key on Gemini API (generativelanguage); used only when no service-account JSON.
  apiKey?: string;
  model: string;
  voice: string;
  onAudio: (base64Mulaw: string) => void;
  onError?: (err: Error) => void;
  onRetry?: (attempt: number, status: number, delayMs: number) => void;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  /** Gemini Enterprise location: global | us | eu. Defaults to global. */
  location?: string;
  // Task 7 per-pipeline passthrough (validated by the adapter; defaults preserve current output).
  /** Passed through as `generationConfig.speechConfig.voiceConfig`. Default: `{ voice }`. */
  voiceConfig?: unknown;
  /** Passed through as `generationConfig.speechConfig.languageCode`. */
  languageCode?: string;
  /** Passed through as `generationConfig.speechConfig.speechMetadata`. */
  speechMetadata?: unknown;
  /** `generationConfig.responseModalities`. Default: `["AUDIO"]`. */
  responseModalities?: string[];
  /** Audio output mimeType. Default: `AUDIO_MULAW`. */
  audioMimeType?: string;
};

const CLOUD_PLATFORM_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const AI_PLATFORM_BASE = "https://aiplatform.googleapis.com";

// Backoff must not outlive the turn: cancel()/close() abort the signal and wake this.
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Extract base64 μ-law audio from a Gemini Enterprise GenerateContentResponse.
function audioFromGenerateContent(evt: Record<string, unknown>): string | undefined {
  const candidates = evt.candidates as Array<{ content?: { parts?: Array<Record<string, unknown>> } }> | undefined;
  const parts = candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const inline = (part.inlineData ?? part.inline_data) as { data?: string; mimeType?: string; mime_type?: string } | undefined;
    const data = inline?.data;
    if (data) return data;
  }
  return undefined;
}

// SSE `data:` line -> JSON chunk (Gemini Enterprise alt=sse streaming).
function parseSseData(line: string): Record<string, unknown> | null {
  if (!line.startsWith("data:")) return null;
  const data = line.slice(5).trim();
  if (!data || data === "[DONE]") return null;
  try {
    return JSON.parse(data) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function openGeminiTts(opts: GeminiTtsOpts): GeminiTts {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const baseUrl = opts.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta/interactions";
  const queue: string[] = [];
  const idleWaiters: (() => void)[] = [];
  let current: AbortController | null = null;
  let running = false;
  let closed = false;

  // Gemini Enterprise (Vertex AI) mode: OAuth2 service account, no API key.
  const useVertex = Boolean(opts.credentials && opts.projectId);
  const location = opts.location ?? "global";
  let auth: GoogleAuth | null = null;
  let authClientPromise: Promise<AuthClient> | null = null;

  function vertexAuth(): GoogleAuth {
    if (!auth) {
      auth = new GoogleAuth({
        credentials: {
          client_email: opts.credentials!.client_email,
          private_key: opts.credentials!.private_key,
        },
        projectId: opts.projectId,
        scopes: [CLOUD_PLATFORM_SCOPE],
      });
    }
    return auth;
  }

  async function authHeader(): Promise<Record<string, string>> {
    const client = await (authClientPromise ??= vertexAuth().getClient());
    const token = (await client.getAccessToken()).token;
    return token ? { authorization: `Bearer ${token}` } : {};
  }

  function settle() {
    if (running || queue.length) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  // (A) Gemini Enterprise / Vertex AI: generateContent stream, AUDIO_MULAW.
  async function synthesizeVertex(text: string, controller: AbortController): Promise<void> {
    const url =
      `${AI_PLATFORM_BASE}/v1/projects/${encodeURIComponent(opts.projectId!)}` +
      `/locations/${encodeURIComponent(location)}` +
      `/publishers/google/models/${encodeURIComponent(opts.model)}:streamGenerateContent?alt=sse`;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: {
          responseModalities: opts.responseModalities ?? ["AUDIO"],
          speechConfig: {
            voiceConfig: opts.voiceConfig ?? { voice: opts.voice },
            ...(opts.languageCode ? { languageCode: opts.languageCode } : {}),
            ...(opts.speechMetadata !== undefined ? { speechMetadata: opts.speechMetadata } : {}),
          },
          responseFormat: [{ audio: { mimeType: opts.audioMimeType ?? "AUDIO_MULAW" } }],
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      throw new GeminiTtsError(
        res.status,
        await res.text().catch(() => ""),
        retryAfterFromHeader(res.headers.get("retry-after")),
      );
    }
    const decoder = new TextDecoder();
    let buf = "";
    let gotAudio = false;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let sep: number;
      while ((sep = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, sep).trim();
        buf = buf.slice(sep + 1);
        const evt = parseSseData(line);
        if (!evt) continue;
        const error = geminiStreamError(evt);
        if (error) throw new GeminiTtsError(res.status, error);
        const audio = audioFromGenerateContent(evt);
        if (audio && !controller.signal.aborted) {
          gotAudio = true;
          opts.onAudio(audio);
        }
      }
    }
    if (!gotAudio && !controller.signal.aborted && !closed) {
      throw new GeminiTtsError(res.status, "stream returned no audio");
    }
  }

  // (B) Gemini API legacy `interactions` + `x-goog-api-key`. NOT Vertex.
  async function synthesizeDirect(text: string, controller: AbortController): Promise<void> {
    const res = await fetchImpl(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(opts.apiKey ? { "x-goog-api-key": opts.apiKey } : {}),
      },
      body: JSON.stringify({
        model: opts.model,
        input: [{ type: "user_input", content: [{ type: "text", text }] }],
        response_format: { type: "audio", mime_type: "audio/mulaw", sample_rate: 8000 },
        generation_config: { speech_config: [{ voice: opts.voice }] },
        stream: true,
      }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      throw new GeminiTtsError(
        res.status,
        await res.text().catch(() => ""),
        retryAfterFromHeader(res.headers.get("retry-after")),
      );
    }
    const decoder = new TextDecoder();
    let buf = "";
    let gotAudio = false;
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
        const error = geminiStreamError(evt as Record<string, unknown>);
        if (error) throw new GeminiTtsError(res.status, error);
        const audio = evt.event_type === "step.delta" && evt.delta?.type === "audio"
          ? evt.delta.data
          : undefined;
        if (audio && !controller.signal.aborted) {
          gotAudio = true;
          opts.onAudio(audio);
        }
      }
    }
    if (!gotAudio && !controller.signal.aborted && !closed) {
      throw new GeminiTtsError(res.status, "stream returned no audio");
    }
  }

  async function drain(): Promise<void> {
    if (running || closed) return;
    running = true;
    while (!closed && queue.length) {
      const text = queue.shift()!;
      const controller = new AbortController();
      current = controller;
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            if (useVertex) {
              await synthesizeVertex(text, controller);
            } else {
              await synthesizeDirect(text, controller);
            }
            break;
          } catch (err) {
            const retryable = err instanceof GeminiTtsError
              && (err.status === 429 || err.status >= 500)
              && attempt < 2;
            if (!retryable || controller.signal.aborted || closed) throw err;
            // A 24 s Retry-After still fits the reply's playback budget once capped.
            const delay = Math.min(err.retryAfterMs ?? 1000, 5000);
            opts.onRetry?.(attempt + 1, err.status, delay);
            await abortableDelay(delay, controller.signal);
            if (controller.signal.aborted || closed) break;
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) opts.onError?.(err as Error);
      } finally {
        if (current === controller) current = null;
      }
    }
    running = false;
    settle();
  }

  function speak(text: string): void {
    if (closed || !text.trim()) return;
    queue.push(text);
    void drain();
  }

  return {
    speak,
    whenIdle() {
      if (!running && !queue.length) return Promise.resolve();
      return new Promise<void>((resolve) => idleWaiters.push(resolve));
    },
    cancel() {
      queue.length = 0;
      current?.abort();
      settle();
    },
    close() {
      closed = true;
      queue.length = 0;
      current?.abort();
      settle();
    },
  };
}
