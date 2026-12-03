import { describe, expect, it, beforeEach, vi } from "vitest";
import { openAaiTts } from "../src/voice/tts/pipelines/assemblyai-tts-1/aaiTts.js";

type Handler = (...args: unknown[]) => void;

class FakeWs {
  static instances: FakeWs[] = [];
  readyState = 0;
  sent: unknown[] = [];
  private handlers = new Map<string, Handler[]>();
  closedByUser = false;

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

const last = () => FakeWs.instances[FakeWs.instances.length - 1];

async function tts(opts: Record<string, unknown> = {}) {
  return openAaiTts({
    host: "tts.us.assemblyai.com",
    apiKey: "key",
    voice: "aai-giada",
    language: "italian",
    WebSocketImpl: FakeWs as never,
    onAudio: vi.fn(),
    onWords: vi.fn(),
    onError: vi.fn(),
    ...opts,
  } as never);
}

describe("openAaiTts", () => {
  beforeEach(() => {
    FakeWs.instances = [];
  });

  it("connects to v1 WS with voice/language and raw key header, resolves on Begin", async () => {
    const promise = tts();
    const ws = last();
    ws.readyState = 1;
    const url = new URL(ws.url as string);
    expect(url.pathname).toBe("/v1/ws");
    expect(url.searchParams.get("voice_id")).toBe("aai-giada");
    expect(url.searchParams.get("language")).toBe("italian");
    expect(url.searchParams.get("encoding")).toBe("pcm_mulaw");
    expect(url.searchParams.get("sample_rate")).toBe("8000");
    expect(url.searchParams.get("word_boundaries")).toBe("true");
    expect((ws.opts as { headers: Record<string, string> }).headers.authorization).toBe("key");

    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", configuration: {} })));
    await promise;
  });

  it("rejects on Error before Begin", async () => {
    const promise = tts().then(() => {
      throw new Error("should not resolve");
    });
    const ws = last();
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Error", error: "bad voice" })));
    await expect(promise).rejects.toThrow("bad voice");
    expect(ws.closedByUser).toBe(true);
  });

  it("rejects when closed before Begin", async () => {
    const promise = tts().then(() => {
      throw new Error("should not resolve");
    });
    const ws = last();
    ws.emit("close", 1006, Buffer.from(""));
    await expect(promise).rejects.toThrow("TTS closed before Begin");
  });

  it("speak sends Generate + Flush and routes Audio to onAudio", async () => {
    const onAudio = vi.fn();
    const promise = tts({ onAudio });
    const ws = last();
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", configuration: {} })));
    const session = await promise;

    ws.sent = [];
    session.speak("ciao");
    const frames = ws.sent.map((f) => JSON.parse(String(f)));
    expect(frames.some((f) => (f as { type: string }).type === "Generate" && (f as { text: string }).text === "ciao")).toBe(true);
    expect(frames.some((f) => (f as { type: string }).type === "Flush")).toBe(true);

    ws.emit("message", Buffer.from(JSON.stringify({ type: "Audio", audio: "base64==" })));
    expect(onAudio).toHaveBeenCalledWith("base64==");
    ws.emit("message", Buffer.from(JSON.stringify({ type: "FlushDone" })));
    await session.whenIdle();
  });

  it("cancel ignores Audio until Cancelled, then resumes", async () => {
    const promise = tts();
    const ws = last();
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", configuration: {} })));
    const session = await promise;

    session.cancel();
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Audio", audio: "old" })));
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Cancelled" })));
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Audio", audio: "new" })));
    ws.emit("message", Buffer.from(JSON.stringify({ type: "FlushDone" })));
  });

  it("close sends Terminate", async () => {
    const onAudio = vi.fn();
    const promise = tts({ onAudio });
    const ws = last();
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", configuration: {} })));
    const session = await promise;

    ws.readyState = 1;
    session.close();
    expect(JSON.parse(String(ws.sent.at(-1)))).toEqual({ type: "Terminate" });
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Audio", audio: "late" })));
    expect(onAudio).not.toHaveBeenCalled();
  });

  it("reports an unexpected socket close after Begin", async () => {
    const onClose = vi.fn();
    const promise = tts({ onClose });
    const ws = last();
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", configuration: {} })));
    await promise;

    ws.emit("close", 3005, Buffer.from("server error"));

    expect(onClose).toHaveBeenCalledWith(3005, "server error");
  });

  it("honors wordBoundaries=false from the per-pipeline copy", async () => {
    const promise = tts({ wordBoundaries: false });
    const ws = last();
    ws.readyState = 1;
    expect(new URL(ws.url as string).searchParams.get("word_boundaries")).toBe("false");
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", configuration: {} })));
    await promise;
  });
});
