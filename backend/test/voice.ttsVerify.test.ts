import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyTtsAccess } from "../src/voice/tts/verify.js";

vi.mock("google-auth-library", () => ({
  GoogleAuth: class {
    async getClient() {
      return { async getAccessToken() { return { token: "test-token" }; } };
    }
  },
}));

type Handler = (...args: unknown[]) => void;

class FakeWs {
  static instances: FakeWs[] = [];
  readyState = 0;
  sent: unknown[] = [];
  closedByUser = false;
  private handlers = new Map<string, Handler[]>();

  constructor(readonly url: string, readonly opts: unknown) {
    FakeWs.instances.push(this);
  }
  on(ev: string, fn: Handler) {
    const list = this.handlers.get(ev) ?? [];
    list.push(fn);
    this.handlers.set(ev, list);
  }
  once(ev: string, fn: Handler) {
    const wrapped: Handler = (...args: unknown[]) => {
      this.off(ev, wrapped);
      fn(...args);
    };
    this.on(ev, wrapped);
  }
  off(ev: string, fn: Handler) {
    this.handlers.set(ev, (this.handlers.get(ev) ?? []).filter((h) => h !== fn));
  }
  emit(ev: string, ...args: unknown[]) {
    for (const fn of [...(this.handlers.get(ev) ?? [])]) fn(...args);
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.closedByUser = true;
    this.readyState = 3;
    this.emit("close", 1000, Buffer.from(""));
  }
}

function sseStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`data: ${line}\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n"));
      controller.close();
    },
  });
}

const GEMINI = {
  provider: "gemini" as const,
  modelId: "gemini-3.8-flash-tts",
  voice: "Kore",
  language: "English",
  apiKey: "gemini-key",
  aaiHost: "tts.us.assemblyai.com",
};
const AAI = {
  provider: "assemblyai" as const,
  modelId: "assemblyai-tts-1",
  voice: "aai-kyla",
  language: "english",
  apiKey: "aai-key",
  aaiHost: "tts.us.assemblyai.com",
  WebSocketImpl: FakeWs as never,
};

describe("verifyTtsAccess", () => {
  beforeEach(() => {
    FakeWs.instances = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("throws an actionable error on Gemini 401, including modelId and status", async () => {
    const fetchImpl = vi.fn(async () => new Response("invalid api key", { status: 401 })) as unknown as typeof fetch;
    let msg = "";
    try {
      await verifyTtsAccess({ ...GEMINI, fetchImpl });
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg).toContain(GEMINI.modelId);
    expect(msg).toContain("401");

    // The probe must exercise the same interaction the runtime sends.
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("gemini-key");
    expect(JSON.parse(String(init.body))).toEqual({
      model: GEMINI.modelId,
      input: [{ type: "user_input", content: [{ type: "text", text: "ok" }] }],
      response_format: { type: "audio", mime_type: "audio/mulaw", sample_rate: 8000 },
      generation_config: { speech_config: [{ voice: "Kore" }] },
      stream: true,
    });
  });

  it("resolves on a Gemini interaction that actually streams audio, and releases the stream", async () => {
    const stream = sseStream([
      JSON.stringify({ event_type: "step.delta", delta: { type: "audio", data: "AA==" } }),
    ]);
    const cancel = vi.spyOn(stream, "cancel");
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, body: stream })) as unknown as typeof fetch;
    await expect(verifyTtsAccess({ ...GEMINI, fetchImpl })).resolves.toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("rejects a Gemini 200 stream that carries an error event", async () => {
    const fetchImpl = vi.fn(async () => new Response(sseStream([
      JSON.stringify({ event_type: "error", error: { code: 403, message: "model not enabled" } }),
    ]))) as unknown as typeof fetch;
    let msg = "";
    try {
      await verifyTtsAccess({ ...GEMINI, fetchImpl });
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg).toContain(GEMINI.modelId);
    expect(msg).toContain("model not enabled");
  });

  it("rejects a Gemini 200 stream with no audio deltas", async () => {
    const fetchImpl = vi.fn(async () => new Response(sseStream([
      JSON.stringify({ event_type: "step.delta", delta: { type: "text", data: "thinking" } }),
    ]))) as unknown as typeof fetch;
    let msg = "";
    try {
      await verifyTtsAccess({ ...GEMINI, fetchImpl });
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg).toContain(GEMINI.modelId);
    expect(msg).toMatch(/no audio|mute/i);
  });

  it("throws when AAI TTS rejects before Begin", async () => {
    const promise = verifyTtsAccess(AAI);
    const ws = FakeWs.instances.at(-1)!;
    const url = new URL(ws.url);
    expect(url.pathname).toBe("/v1/ws");
    expect(url.searchParams.get("voice_id")).toBe("aai-kyla");
    expect(url.searchParams.get("language")).toBe("english");
    expect((ws.opts as { headers: Record<string, string> }).headers.authorization).toBe("aai-key");

    ws.emit("message", Buffer.from(JSON.stringify({ type: "Error", error: "invalid voice id" })));
    let msg = "";
    try {
      await promise;
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg).toContain("invalid voice id");
    expect(msg).toContain("aai-kyla");
    expect(ws.closedByUser).toBe(true);
  });

  it("waits for Begin, then terminates the AAI probe session", async () => {
    const promise = verifyTtsAccess(AAI);
    const ws = FakeWs.instances.at(-1)!;
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin" })));
    await expect(promise).resolves.toBeUndefined();
    expect(JSON.parse(String(ws.sent.at(-1)))).toEqual({ type: "Terminate" });
  });

  it("probes Gemini Vertex (service account) generateContent and requires audio", async () => {
    const encoder = new TextEncoder();
    const sse = `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { data: "AA==", mimeType: "audio/mulaw" } }] } }],
    })}\n\n`;
    const fetchMock = vi.fn(async () => new Response(
      new ReadableStream({ start(c) { c.enqueue(encoder.encode(sse)); c.close(); } }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    await expect(verifyTtsAccess({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      voice: "Kore",
      language: "English",
      aaiHost: "tts.us.assemblyai.com",
      credentials: { client_email: "sa@example.iam.gserviceaccount.com", private_key: "key" },
      projectId: "test-project",
    })).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("projects/test-project");
    expect(url).toContain(":streamGenerateContent");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-token");
    expect(JSON.parse(String(init.body))).toMatchObject({
      generationConfig: { responseModalities: ["AUDIO"] },
    });
    // Vertex mode must not fall back to the direct Gemini API.
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("generativelanguage.googleapis.com"))).toBe(false);
  });

  it("throws not implemented for the grok stub, with no cross-provider probe", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    await expect(verifyTtsAccess({
      provider: "grok", modelId: "grok-tts", voice: "", language: "en",
      aaiHost: "tts.us.assemblyai.com", fetchImpl, WebSocketImpl: FakeWs as never,
    })).rejects.toThrow(/not implemented/i);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(FakeWs.instances).toHaveLength(0);
  });

  it("throws not implemented for the cartesia stub, with no cross-provider probe", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    await expect(verifyTtsAccess({
      provider: "cartesia", modelId: "cartesia", voice: "", language: "en",
      aaiHost: "tts.us.assemblyai.com", fetchImpl, WebSocketImpl: FakeWs as never,
    })).rejects.toThrow(/not implemented/i);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(FakeWs.instances).toHaveLength(0);
  });

  it("does not cross: assemblyai probe never touches Gemini and vice versa", async () => {
    // AssemblyAI selected: no Gemini HTTP call is made.
    const aaiFetch = vi.fn() as unknown as typeof fetch;
    const promise = verifyTtsAccess({ ...AAI, fetchImpl: aaiFetch });
    const ws = FakeWs.instances.at(-1)!;
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin" })));
    await expect(promise).resolves.toBeUndefined();
    expect(aaiFetch).not.toHaveBeenCalled();

    // Gemini selected: no AssemblyAI WebSocket is opened.
    FakeWs.instances = [];
    const fetchImpl = vi.fn(async () => new Response(sseStream([
      JSON.stringify({ event_type: "step.delta", delta: { type: "audio", data: "AA==" } }),
    ]))) as unknown as typeof fetch;
    await expect(verifyTtsAccess({ ...GEMINI, fetchImpl })).resolves.toBeUndefined();
    expect(FakeWs.instances).toHaveLength(0);
  });
});
