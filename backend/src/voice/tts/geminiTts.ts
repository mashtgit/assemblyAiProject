// CallMax platform Gemini TTS (key stays in Railway GEMINI_PLATFORM_API).
// One HTTP request per sentence; μ-law 8 kHz goes straight to Twilio.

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
  if (!String(evt.event_type ?? "").toLowerCase().includes("error")) return null;
  const error = evt.error as { code?: unknown; message?: unknown } | undefined;
  return String(error?.message ?? evt.message ?? error?.code ?? evt.code ?? evt.event_type ?? "Gemini TTS error");
}

type GeminiTtsOpts = {
  apiKey: string;
  model: string;
  voice: string;
  onAudio: (base64Mulaw: string) => void;
  onError?: (err: Error) => void;
  onRetry?: (attempt: number, status: number, delayMs: number) => void;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
};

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

export function openGeminiTts(opts: GeminiTtsOpts): GeminiTts {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const baseUrl = opts.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta/interactions";
  const queue: string[] = [];
  const idleWaiters: (() => void)[] = [];
  let current: AbortController | null = null;
  let running = false;
  let closed = false;

  function settle() {
    if (running || queue.length) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  async function synthesize(text: string, controller: AbortController): Promise<void> {
    const res = await fetchImpl(baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": opts.apiKey },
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
            await synthesize(text, controller);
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
