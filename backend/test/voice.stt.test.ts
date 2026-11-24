import { describe, expect, it, vi } from "vitest";
import { connectStt } from "../src/voice/stt/aaiStt.js";

type Handler = (...args: unknown[]) => void;

class FakeWs {
  static instances: FakeWs[] = [];
  readyState = 0;
  sent: unknown[] = [];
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
    const wrapped: Handler = (...args) => {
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
}

const last = () => FakeWs.instances[FakeWs.instances.length - 1];

function session(overrides: Record<string, unknown> = {}) {
  return connectStt({
    host: "streaming.assemblyai.com",
    apiKey: "key",
    mode: "balanced",
    languageCodes: ["it"],
    keyterms: ["CallMax"],
    voiceFocus: true,
    agentContext: "Buongiorno!",
    WebSocketImpl: FakeWs as never,
    ...overrides,
  });
}

describe("connectStt", () => {
  it("builds the v3 connection URL with μ-law 8 kHz and agent context", () => {
    session();
    const url = new URL(last().url);
    expect(url.pathname).toBe("/v3/ws");
    expect(url.searchParams.get("speech_model")).toBe("assemblyai-stt-3-7-realtime-agent");
    expect(url.searchParams.get("encoding")).toBe("pcm_mulaw");
    expect(url.searchParams.get("sample_rate")).toBe("8000");
    expect(url.searchParams.get("mode")).toBe("balanced");
    expect(url.searchParams.get("language_detection")).toBe("true");
    expect(url.searchParams.get("language_codes")).toBe('["it"]');
    expect(url.searchParams.get("keyterms_prompt")).toBe('["CallMax"]');
    expect(url.searchParams.get("agent_context")).toBe("Buongiorno!");
    expect(url.searchParams.get("voice_focus")).toBe("near-field");
    expect((last().opts as { headers: Record<string, string> }).headers.authorization).toBe("key");
  });

  it("limits STT turn carryover so multilingual calls do not drift toward a past language", () => {
    session();
    expect(new URL(last().url).searchParams.get("previous_context_n_turns")).toBe("1");
  });

  it("adds prompt to the connection query when provided", () => {
    session({ prompt: "Il cliente chiama per un ordine" });
    expect(new URL(last().url).searchParams.get("prompt")).toBe("Il cliente chiama per un ordine");
  });

  it("omits prompt from the query when empty", () => {
    session({ prompt: "" });
    expect(new URL(last().url).searchParams.has("prompt")).toBe(false);
  });

  it("sends prompt in UpdateConfiguration", () => {
    const stt = session();
    const ws = last();
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", id: "s1", configuration: {} })));
    stt.update({ prompt: "Chiamata su ordine 123" });
    expect(JSON.parse(String(ws.sent.at(-1)))).toEqual({
      type: "UpdateConfiguration", prompt: "Chiamata su ordine 123",
    });
  });

  it("queues audio until Begin, then sends binary frames", () => {
    const stt = session();
    const ws = last();
    const send = vi.spyOn(ws, "send");
    const audio = Buffer.alloc(800, 1);
    stt.sendAudio(audio);
    expect(send).not.toHaveBeenCalled();
    ws.readyState = 1;
    ws.emit("open");
    expect(send).not.toHaveBeenCalled();
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", id: "s1", configuration: { model: "m" } })));
    expect(send).toHaveBeenCalledWith(audio);
  });

  it("maps Turn/SpeechStarted and stops after Termination", () => {
    const onBegin = vi.fn();
    const onTurn = vi.fn();
    const onSpeechStarted = vi.fn();
    const onClose = vi.fn();
    const stt = session({ onBegin, onTurn, onSpeechStarted, onClose });
    const ws = last();
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", id: "s1", configuration: {} })));
    expect(onBegin).toHaveBeenCalledWith("s1", {});
    ws.emit("message", Buffer.from(JSON.stringify({ type: "SpeechStarted" })));
    expect(onSpeechStarted).toHaveBeenCalled();
    ws.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "ciao", end_of_turn: true, language_code: "it", turn_order: 2,
    })));
    expect(onTurn).toHaveBeenCalledWith({
      transcript: "ciao", endOfTurn: true, languageCode: "it", languageConfidence: null, turnOrder: 2,
    });

    ws.emit("message", Buffer.from(JSON.stringify({ type: "Termination" })));
    ws.emit("close", 1000, Buffer.from(""));
    expect(onClose).not.toHaveBeenCalled();

    stt.update({ agentContext: "Come posso aiutare?" });
    const frame = JSON.parse(String(ws.sent.at(-1)));
    expect(frame).toEqual({ type: "UpdateConfiguration", agent_context: "Come posso aiutare?" });
  });

  it("forwards language_confidence from the Turn message", () => {
    const onTurn = vi.fn();
    session({ onTurn });
    const ws = last();
    ws.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "ciao", end_of_turn: true,
      language_code: "it", language_confidence: 0.87, turn_order: 1,
    })));
    expect(onTurn).toHaveBeenCalledWith({
      transcript: "ciao", endOfTurn: true, languageCode: "it", languageConfidence: 0.87, turnOrder: 1,
    });
  });

  it("terminate sends a Terminate frame", () => {
    const stt = session();
    const ws = last();
    ws.readyState = 1;
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", id: "s1", configuration: {} })));
    stt.terminate();
    expect(JSON.parse(String(ws.sent.at(-1)))).toEqual({ type: "Terminate" });
  });

  it("remembers termination requested while the socket is still connecting", () => {
    const stt = session();
    const ws = last();
    stt.terminate();
    expect(ws.sent).toHaveLength(0);

    ws.readyState = 1;
    ws.emit("open");
    expect(ws.sent).toHaveLength(0);
    ws.emit("message", Buffer.from(JSON.stringify({ type: "Begin", id: "s1", configuration: {} })));

    expect(JSON.parse(String(ws.sent.at(-1)))).toEqual({ type: "Terminate" });
  });
});
