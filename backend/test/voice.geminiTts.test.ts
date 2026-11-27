import { afterEach, describe, expect, it, vi } from "vitest";
import { GeminiTtsError, openGeminiTts } from "../src/voice/tts/geminiTts.js";

const originalFetch = globalThis.fetch;

function sseBody(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`data: ${line}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

describe("openGeminiTts", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("posts to the interactions endpoint with mulaw 8 kHz and streams audio deltas", async () => {
    const onAudio = vi.fn();
    const captured: { url: string; body: unknown; headers: Record<string, string> }[] = [];
    globalThis.fetch = (vi.fn((url: string, init: RequestInit) => {
      captured.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
      return Promise.resolve(
        new Response(sseBody([
          JSON.stringify({ event_type: "step.delta", delta: { type: "audio", data: "AA==" } }),
          JSON.stringify({ event_type: "step.completed", delta: { type: "audio", data: "WRONG" } }),
          JSON.stringify({ event_type: "step.delta", delta: { type: "text", data: "ignore" } }),
        ])) as Response,
      );
    })) as unknown as typeof fetch;

    const tts = openGeminiTts({
      apiKey: "gemini-key",
      model: "gemini-3.8-flash-tts",
      voice: "Kore",
      onAudio,
    });
    tts.speak("hello");
    await new Promise((r) => setTimeout(r, 50));
    await tts.whenIdle();

    expect(captured).toHaveLength(1);
    expect(captured[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(captured[0].headers["x-goog-api-key"]).toBe("gemini-key");
    expect(captured[0].body.model).toBe("gemini-3.8-flash-tts");
    expect(captured[0].body.response_format).toEqual({ type: "audio", mime_type: "audio/mulaw", sample_rate: 8000 });
    expect(captured[0].body.generation_config).toEqual({ speech_config: [{ voice: "Kore" }] });
    expect(captured[0].body.stream).toBe(true);
    expect(onAudio.mock.calls).toEqual([["AA=="]]);
  });

  it("serializes sentence requests so Twilio audio stays in sentence order", async () => {
    const requests: string[] = [];
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const encoder = new TextEncoder();
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        input: Array<{ content: Array<{ text: string }> }>;
      };
      requests.push(body.input[0].content[0].text);
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.push(controller);
        },
      }));
    }) as unknown as typeof fetch;
    const onAudio = vi.fn();
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio, fetchImpl });

    tts.speak("first");
    tts.speak("second");
    await vi.waitFor(() => expect(requests).toEqual(["first"]));

    controllers[0].enqueue(encoder.encode(`data: ${JSON.stringify({ event_type: "step.delta", delta: { type: "audio", data: "FIRST" } })}\n\n`));
    controllers[0].close();
    await vi.waitFor(() => expect(requests).toEqual(["first", "second"]));
    controllers[1].enqueue(encoder.encode(`data: ${JSON.stringify({ event_type: "step.delta", delta: { type: "audio", data: "SECOND" } })}\n\n`));
    controllers[1].close();
    await tts.whenIdle();

    expect(onAudio.mock.calls).toEqual([["FIRST"], ["SECOND"]]);
  });

  it("surfaces non-ok responses as an error", async () => {
    const onError = vi.fn();
    globalThis.fetch = vi.fn(() => Promise.resolve(new Response("boom", { status: 403 })) as Response);
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio: vi.fn(), onError });
    tts.speak("hello");
    await new Promise((r) => setTimeout(r, 100));
    expect(onError).toHaveBeenCalled();
  });

  it("surfaces HTTP status and body in the error message", async () => {
    const onError = vi.fn();
    globalThis.fetch = vi.fn(() => Promise.resolve(
      new Response("unauthorized: invalid API key", { status: 401 }) as Response,
    ));
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio: vi.fn(), onError });
    tts.speak("hello");
    await new Promise((r) => setTimeout(r, 100));

    expect(onError).toHaveBeenCalledOnce();
    const err = onError.mock.calls[0][0] as Error & { status?: number; body?: string };
    expect(err).toBeInstanceOf(GeminiTtsError);
    expect(err.status).toBe(401);
    expect(err.body).toBe("unauthorized: invalid API key");
    expect(err.message).toMatch(/401.*unauthorized/);
  });

  it("retries a 429 once using Retry-After and then streams audio", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(new Response(sseBody([JSON.stringify({
        event_type: "step.delta", delta: { type: "audio", data: "AA==" },
      })])));
    const onAudio = vi.fn(); const onError = vi.fn();
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio, onError, fetchImpl });
    tts.speak("hello");
    await tts.whenIdle();

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onAudio).toHaveBeenCalledWith("AA==");
    expect(onError).not.toHaveBeenCalled();
  });

  it("emits onRetry with the reused Retry-After delay before a successful retry", async () => {
    const onRetry = vi.fn();
    const onAudio = vi.fn();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "retry-after": "0.05" } }))
      .mockResolvedValueOnce(new Response(sseBody([JSON.stringify({
        event_type: "step.delta", delta: { type: "audio", data: "AA==" },
      })])));
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio, fetchImpl, onRetry });
    tts.speak("hello");
    await tts.whenIdle();

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith(1, 429, 50);
    expect(onAudio).toHaveBeenCalledWith("AA==");
  });

  it("does not retry a 403", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("forbidden", { status: 403 }));
    const onError = vi.fn();
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio: vi.fn(), onError, fetchImpl });
    tts.speak("hello");
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("stops after two retries and reports the error once", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(
      new Response("rate limited", { status: 429, headers: { "retry-after": "0" } }),
    ));
    const onError = vi.fn();
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio: vi.fn(), onError, fetchImpl });
    tts.speak("hello");
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("keeps retryAfterMs from the header or a retry-in phrase", () => {
    expect(new GeminiTtsError(429, "rate limited", 3000).retryAfterMs).toBe(3000);
    expect(new GeminiTtsError(429, "resource exhausted, retry in 24s").retryAfterMs).toBe(24_000);
    expect(new GeminiTtsError(403, "forbidden").retryAfterMs).toBeNull();
  });

  it("forwards an HTTP 200 error event to onError and emits no audio", async () => {
    const onAudio = vi.fn();
    const onError = vi.fn();
    globalThis.fetch = vi.fn(async () => new Response(sseBody([
      JSON.stringify({ event_type: "error", error: { code: 403, message: "model not enabled" } }),
    ]))) as unknown as typeof fetch;
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio, onError });
    tts.speak("hello");
    await new Promise((r) => setTimeout(r, 100));

    expect(onAudio).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect((onError.mock.calls[0][0] as Error).message).toContain("model not enabled");
  });

  it("reports a streamed response with no audio deltas as an error", async () => {
    const onAudio = vi.fn();
    const onError = vi.fn();
    globalThis.fetch = vi.fn(async () => new Response(sseBody([
      JSON.stringify({ event_type: "step.delta", delta: { type: "text", data: "thinking" } }),
    ]))) as unknown as typeof fetch;
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio, onError });
    tts.speak("hello");
    await new Promise((r) => setTimeout(r, 100));

    expect(onAudio).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
  });

  it("cancel during retry backoff settles whenIdle promptly with no audio", async () => {
    const onAudio = vi.fn();
    const fetchImpl = vi.fn(() => Promise.resolve(
      new Response("rate limited", { status: 429, headers: { "retry-after": "5" } }),
    ));
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio, fetchImpl });
    tts.speak("hello");
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    // Let the 429 body finish parsing so the backoff timer is actually armed.
    await new Promise((r) => setTimeout(r, 50));
    const idle = tts.whenIdle();

    let guard: NodeJS.Timeout;
    const timeout = new Promise<void>((_, reject) => {
      guard = setTimeout(() => reject(new Error("whenIdle did not settle within 500 ms of cancel")), 500);
    });
    tts.cancel();
    try {
      await Promise.race([idle, timeout]);
    } finally {
      clearTimeout(guard!);
    }

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onAudio).not.toHaveBeenCalled();
  });

  it("cancel aborts in-flight requests", async () => {
    const onAudio = vi.fn();
    let abort: (() => void) | null = null;
    globalThis.fetch = (vi.fn(() => {
      return new Promise<Response>((resolve) => {
        abort = () => resolve(new Response(null, { status: 200 }));
      });
    })) as unknown as typeof fetch;
    const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio });
    tts.speak("hello");
    tts.cancel();
    abort?.();
    await new Promise((r) => setTimeout(r, 50));
    expect(onAudio).not.toHaveBeenCalled();
  });
});
