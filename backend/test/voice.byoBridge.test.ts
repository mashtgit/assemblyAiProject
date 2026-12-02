import { afterEach, describe, expect, it, vi } from "vitest";
import { createByoBridge, type BridgeDeps, type TtsLike } from "../src/voice/byoBridge.js";
import type { LlmEvent } from "../src/voice/llm/chat.js";

type Handler = (...args: unknown[]) => void;

class FakeWs {
  readyState = 1;
  sent: unknown[] = [];
  url = "";
  private handlers = new Map<string, Handler[]>();
  constructor(url: string) { this.url = url; }
  on(ev: string, fn: Handler) {
    const list = this.handlers.get(ev) ?? [];
    list.push(fn);
    this.handlers.set(ev, list);
  }
  once(ev: string, fn: Handler) {
    const wrapped: Handler = (...a: unknown[]) => { this.off(ev, wrapped); fn(...a); };
    this.on(ev, wrapped);
  }
  off(ev: string, fn: Handler) {
    this.handlers.set(ev, (this.handlers.get(ev) ?? []).filter((h) => h !== fn));
  }
  emit(ev: string, ...a: unknown[]) {
    for (const fn of [...(this.handlers.get(ev) ?? [])]) fn(...a);
  }
  send(data: unknown) { this.sent.push(data); }
}

type SttOptions = Parameters<NonNullable<BridgeDeps["openStt"]>>[0];
type TtsOptions = Parameters<NonNullable<BridgeDeps["openTts"]>>[0];
type ChatOptions = Parameters<NonNullable<BridgeDeps["chat"]>>[0];

function baseDeps(overrides: Partial<BridgeDeps> = {}) {
  const media: string[] = [];
  const marks: string[] = [];
  const clears: string[] = [];
  const sttSends: Buffer[] = [];
  const llmEvents: LlmEvent[] = [];
  const chatMessages: Array<ChatOptions["messages"]> = [];
  const ttsSpeaks: Array<{ language: string; text: string }> = [];
  const ttsCloses: string[] = [];
  const ttsCancels: string[] = [];
  let ttsPending = 0;
  const idleWaiters: Array<() => void> = [];

  const finishTts = async () => {
    ttsPending = 0;
    for (const resolve of idleWaiters.splice(0)) resolve();
    await Promise.resolve();
  };

  const openStt = vi.fn((opts: SttOptions) => {
    const ws = new FakeWs("wss://x/v3/ws?agent_context=Hello!");
    ws.on("message", (data: unknown) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "Begin" && opts.onBegin) opts.onBegin(String(msg.id ?? ""), msg.configuration ?? {});
        else if (msg.type === "SpeechStarted" && opts.onSpeechStarted) opts.onSpeechStarted();
        else if (msg.type === "Turn" && opts.onTurn) {
          opts.onTurn({
            transcript: String(msg.transcript ?? ""),
            endOfTurn: msg.end_of_turn === true,
            languageCode: msg.language_code ? String(msg.language_code) : null,
            languageConfidence: typeof msg.language_confidence === "number" ? msg.language_confidence : null,
            turnOrder: Number(msg.turn_order ?? 0),
          });
        }
      } catch {}
    });
    ws.on("close", (code: number, reason: string) => opts.onClose?.(code, reason));
    return { sendAudio: (buf: Buffer) => sttSends.push(buf), update: vi.fn(), terminate: vi.fn(), _ws: ws };
  });
  const openTts = vi.fn(async (opts: TtsOptions): Promise<TtsLike> => {
    const key = opts.language;
    return {
      speak: (text: string) => {
        ttsSpeaks.push({ language: key, text });
        ttsPending += 1;
      },
      whenIdle: () => ttsPending === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => idleWaiters.push(resolve)),
      cancel: () => {
        ttsCancels.push(key);
        void finishTts();
      },
      close: () => {
        ttsCloses.push(`close:${key}`);
        void finishTts();
      },
    };
  });

  const deps: BridgeDeps = {
    agent: {
      name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
      languageCodes: ["en"], keyterms: ["CallMax"], maxDurationSeconds: 180,
    },
    callId: "call-1",
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    sender: {
      media: (b64: string) => media.push(b64),
      clear: () => clears.push("clear"),
      mark: (name: string) => marks.push(name),
    },
    config: {
      aaiStreamingHost: "streaming.assemblyai.com", aaiTtsHost: "tts.us.assemblyai.com",
      aaiSttMode: "balanced", aaiVoiceFocus: true, assemblyAiApiKey: "aai-key", geminiPlatformApiKey: "gemini-key",
    },
    llm: { base_url: "https://llm-gateway.assemblyai.com/v1", model: "gemini-3.6-flash", api_key: "key" },
    provider: "assemblyai" as const, modelId: "assemblyai-tts-1",
    onEnd: vi.fn((reason: string) => ttsCloses.push(`end:${reason}`)),
    openStt,
    openTts,
    chat: async function* (opts: ChatOptions) {
      chatMessages.push(opts.messages);
      for (const e of llmEvents) {
        await new Promise((r) => setTimeout(r, 10));
        yield e;
      }
      yield { type: "done" };
    },
    now: () => 1000,
    ...overrides,
  };
  return { deps, openStt, openTts, media, marks, clears, sttSends, llmEvents, chatMessages, ttsSpeaks, ttsCloses, ttsCancels, finishTts };
}

async function startBridge(ctx: ReturnType<typeof baseDeps>) {
  const bridge = createByoBridge(ctx.deps);
  await bridge.start();
  return bridge;
}

async function finishPlayback(
  ctx: ReturnType<typeof baseDeps>,
  bridge: ReturnType<typeof createByoBridge>,
  mark: string,
) {
  await ctx.finishTts();
  await vi.waitFor(() => expect(ctx.marks).toContain(mark));
  bridge.mark(mark);
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createByoBridge", () => {
  it("opens STT with agent context and speaks greeting", async () => {
    const ctx = baseDeps();
    const bridge = await startBridge(ctx);
    expect(ctx.openStt).toHaveBeenCalled();
    const stt = ctx.openStt.mock.results[0].value._ws;
    expect(stt.url).toContain("agent_context");
    expect(ctx.ttsSpeaks.some((s) => s.text === "Hello!")).toBe(true);
    await ctx.finishTts();
    await vi.waitFor(() => expect(ctx.marks).toContain("greeting"));
    bridge.mark("greeting");
    expect(ctx.deps.onEnd).not.toHaveBeenCalled();
  });

  it("logs the TTS session it opens", async () => {
    const ctx = baseDeps();
    await startBridge(ctx);
    expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({ callId: "call-1", provider: "assemblyai", language: "en" }),
      "byo tts open",
    );
  });

  it("speaks a greeting even when it has no final punctuation", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Welcome",
        languageCodes: ["en"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    const bridge = await startBridge(ctx);
    expect(ctx.ttsSpeaks.some((s) => s.text === "Welcome")).toBe(true);
  });

  it("keeps the selected AssemblyAI pipeline for an unsupported language (no cross-provider fallback)", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "Ты полезный.", greeting: "Здравствуйте!",
        languageCodes: ["ru"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    await startBridge(ctx);
    expect(ctx.openTts).toHaveBeenCalledWith(expect.objectContaining({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "ru",
    }));
    expect(ctx.openTts).not.toHaveBeenCalledWith(expect.objectContaining({ provider: "gemini" }));
  });

  it("keeps unsupported-language AssemblyAI on the selected provider without a cross-provider warning", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "Ты полезный.", greeting: "Hello!",
        languageCodes: ["ru"], keyterms: [], maxDurationSeconds: 180,
      },
      config: {
        aaiStreamingHost: "streaming.assemblyai.com", aaiTtsHost: "tts.us.assemblyai.com",
        aaiSttMode: "balanced", aaiVoiceFocus: true, assemblyAiApiKey: "aai-key", geminiPlatformApiKey: "",
      },
    });
    await startBridge(ctx);
    expect(ctx.openTts).toHaveBeenCalledWith(expect.objectContaining({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      language: "ru",
    }));
    expect(ctx.openTts).not.toHaveBeenCalledWith(expect.objectContaining({ provider: "gemini" }));
    expect(ctx.deps.log.warn).not.toHaveBeenCalledWith(
      expect.objectContaining({ callId: "call-1" }),
      expect.stringContaining("AssemblyAI TTS does not support"),
    );
  });

  it("does not fall back to Gemini when opening a supported-language AssemblyAI session fails", async () => {
    const opened: string[] = [];
    const session = {
      speak: vi.fn(), whenIdle: () => Promise.resolve(), cancel: vi.fn(), close: vi.fn(),
    };
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "Sei utile.", greeting: "Ciao!",
        languageCodes: ["it"], keyterms: [], maxDurationSeconds: 180,
      },
      openTts: vi.fn(async (opts: { provider: string }) => {
        opened.push(opts.provider);
        if (opts.provider === "assemblyai") throw new Error("AAI unavailable");
        return session;
      }),
    });
    // An open failure rejects; with default allowCrossProviderFallback=false
    // nothing else is tried, and the call itself stays up.
    await expect(startBridge(ctx)).resolves.toBeDefined();
    expect(opened).toEqual(["assemblyai"]);
    expect(session.speak).not.toHaveBeenCalled();
  });

  it("does not fall back to AssemblyAI when opening configured Gemini fails", async () => {
    const opened: string[] = [];
    const session = {
      speak: vi.fn(), whenIdle: () => Promise.resolve(), cancel: vi.fn(), close: vi.fn(),
    };
    const ctx = baseDeps({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      agent: {
        name: "support", systemPrompt: "Sei utile.", greeting: "Ciao!",
        languageCodes: ["it"], keyterms: [], maxDurationSeconds: 180,
      },
      openTts: vi.fn(async (opts: TtsOptions) => {
        opened.push(opts.provider);
        if (opts.provider === "gemini") throw new Error("Gemini unavailable");
        return session;
      }),
    });
    await expect(startBridge(ctx)).resolves.toBeDefined();
    expect(opened).toEqual(["gemini"]);
    expect(session.speak).not.toHaveBeenCalled();
  });

  it("media → chunker → STT sendAudio", async () => {
    const ctx = baseDeps();
    const bridge = await startBridge(ctx);
    const frame = Buffer.alloc(160).toString("base64"); // one 20 ms Twilio frame
    bridge.media(frame);
    expect(ctx.sttSends).toHaveLength(0);
    [1, 2, 3, 4].forEach(() => bridge.media(frame));
    expect(ctx.sttSends).toHaveLength(1);
    expect(ctx.sttSends[0]).toHaveLength(800);
  });

  it("final STT turn → LLM → TTS speak", async () => {
    const ctx = baseDeps();
    ctx.llmEvents.push({ type: "text", text: "Hi there. How can I help?" }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "hello", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => {
      expect(ctx.ttsSpeaks.some((s) => s.text === "Hi there.")).toBe(true);
      expect(ctx.ttsSpeaks.some((s) => s.text === "How can I help?")).toBe(true);
    });
    await ctx.finishTts();
    await vi.waitFor(() => expect(ctx.marks).toContain("reply-1"));
    bridge.mark("reply-1");
    await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: "call-1",
        turnOrder: 1,
        languageCode: "en",
        eotToFirstTokenMs: 0,
        llmFirstTokenMs: 0,
        ttsProvider: "assemblyai",
        ttsLanguage: "en",
        bargeIns: 0,
        toolCalls: 0,
      }),
      "byo reply",
    ));
  });

  it("logs the spoken answer and the LLM model on reply", async () => {
    const ctx = baseDeps();
    ctx.llmEvents.push({ type: "text", text: "Hello back." }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "hello", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "Hello back.")).toBe(true));
    await ctx.finishTts();
    await vi.waitFor(() => expect(ctx.marks).toContain("reply-1"));
    bridge.mark("reply-1");
    await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: "call-1",
        turnOrder: 1,
        answer: "Hello back.",
        llmModel: "gemini-3.6-flash",
        eotToFirstTokenMs: 0,
      }),
      "byo reply",
    ));
  });

  it("matches marks per turn", async () => {
    const gates: Array<() => void> = [];
    let chatCalls = 0;
    const ctx = baseDeps({
      chat: async function* () {
        const index = chatCalls;
        chatCalls += 1;
        await new Promise<void>((resolve) => { gates.push(resolve); });
        yield { type: "text", text: index === 0 ? "First answer." : "Second answer." };
        yield { type: "done" };
      },
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;

    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "first question", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(chatCalls).toBe(1));
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "second question", end_of_turn: true, turn_order: 2,
    })));
    await vi.waitFor(() => expect(chatCalls).toBe(2));

    gates[0]();
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "First answer.")).toBe(true));
    await ctx.finishTts();
    await vi.waitFor(() => expect(ctx.marks).toContain("reply-1"));

    gates[1]();
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "Second answer.")).toBe(true));
    await ctx.finishTts();
    await vi.waitFor(() => expect(ctx.marks).toContain("reply-2"));

    const info = ctx.deps.log.info as ReturnType<typeof vi.fn>;
    const replies = () => info.mock.calls.filter((c) => c[1] === "byo reply");
    expect(replies()).toHaveLength(0);

    bridge.mark("reply-99");
    await Promise.resolve();
    expect(replies()).toHaveLength(0);

    bridge.mark("reply-1");
    await vi.waitFor(() => expect(replies()).toHaveLength(1));
    expect(replies()[0][0]).toMatchObject({ callId: "call-1", turnOrder: 1 });

    bridge.mark("reply-2");
    await vi.waitFor(() => expect(replies()).toHaveLength(2));
    expect(replies()[1][0]).toMatchObject({ callId: "call-1", turnOrder: 2 });
  });

  it("switches reply language when confidence is high", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: ["en", "ru"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "привет", end_of_turn: true,
      language_code: "ru", language_confidence: 0.87, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages.at(-1)?.[0]?.content).toContain("If that language is unclear, reply in English."));
  });

  it("switches to the caller's language even when confidence is low", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: ["en", "ru", "de"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    ctx.llmEvents.push({ type: "text", text: "Privet." }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "привет", end_of_turn: true,
      language_code: "ru", language_confidence: 0.87, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(1));
    expect(ctx.chatMessages[0][0].content).toContain("If that language is unclear, reply in English.");

    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "Welcher Tag ist heute?", end_of_turn: true,
      language_code: "de", language_confidence: 0.464, turn_order: 2,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(2));
    expect(ctx.chatMessages[1][0].content).toContain("If that language is unclear, reply in English.");
    expect(ctx.chatMessages[1][0].content).not.toContain("reply in Russian.");
  });

  it("replies in English when the detected language is unsupported", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: ["en", "ru"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    ctx.llmEvents.push({ type: "text", text: "English reply." }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "შენ ქართული იცი?", end_of_turn: true,
      language_code: "ka", language_confidence: 0.9, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(1));
    expect(ctx.chatMessages[0][0].content).toContain("If that language is unclear, reply in English.");
    expect(ctx.chatMessages[0][0].content).toContain("Supported reply languages: English.");
    await vi.waitFor(() => expect(ctx.ttsSpeaks).toContainEqual({ language: "en", text: "English reply." }));
    expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        detectedLanguage: "ka", reason: "unsupported", language: "en",
      }),
      "byo language decision",
    );
  });

  it("trusts Cyrillic words over a wrong STT language label", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: ["en", "ru"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "Я тебя не расслышал.", end_of_turn: true,
      language_code: "de", language_confidence: 0.493871, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(1));
    expect(ctx.chatMessages[0][0].content).toContain("If that language is unclear, reply in English.");
    expect(ctx.chatMessages[0][0].content).toContain("The speech-to-text hint for the caller's last message is German");
    expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        detectedLanguage: "de", reason: "script", script: "cyrillic", language: "ru", accepted: true,
      }),
      "byo language decision",
    );
  });

  it("logs the rejected language decision", async () => {
    const ctx = baseDeps();
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "გამარჯობა", end_of_turn: true,
      language_code: "ka", language_confidence: 0.2, turn_order: 7,
    })));
    await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: "call-1",
        turnOrder: 7,
        detectedLanguage: "ka",
        languageConfidence: 0.2,
        accepted: false,
        reason: "unsupported",
        language: "en",
      }),
      "byo language decision",
    ));
  });

  it("logs the STT transcript in the language decision", async () => {
    const ctx = baseDeps();
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "привет", end_of_turn: true,
      language_code: "ru", language_confidence: 0.9, turn_order: 1,
    })));
    expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({ callId: "call-1", turnOrder: 1, transcript: "привет" }),
      "byo language decision",
    );
  });

  it("logs the system message", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: ["en", "ru"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    ctx.llmEvents.push({ type: "text", text: "Hi there." }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "привет", end_of_turn: true,
      language_code: "ru", language_confidence: 1, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(1));
    const log = ctx.deps.log.info as ReturnType<typeof vi.fn>;
    const entry = log.mock.calls.find((c) => c[1] === "byo llm messages")?.[0];
    expect(entry).toMatchObject({ callId: "call-1", turnOrder: 1, languageCode: "ru" });
    expect(entry.systemMessage).toContain("If that language is unclear, reply in English.");
    expect(entry.systemMessage).toContain("You can reply in any of the supported listed languages.");
    expect(entry.systemMessage).toMatch(/Put the tag first, before any words\.$/);
    expect(entry.systemMessage.indexOf("Current UTC date/time:")).toBeLessThan(entry.systemMessage.indexOf("If that language is unclear, reply in English."));
    expect(typeof entry.historyMessages).toBe("number");
  });

  it("adds an assistant marker after an interrupted reply", async () => {
    const ctx = baseDeps();
    ctx.llmEvents.push({ type: "text", text: "A long answer that gets cut off." }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "tell me", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(1));

    bridge.speechStarted();
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "more please", end_of_turn: true, turn_order: 2,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(2));

    const roles = ctx.chatMessages[1].map((m) => m.role);
    for (let i = 1; i < roles.length; i += 1) {
      expect(roles[i - 1] === "user" && roles[i] === "user").toBe(false);
    }
    expect(ctx.chatMessages[1].some((m) => m.role === "assistant" && m.content === "(answer interrupted)")).toBe(true);
  });

  it("does not steer STT and describes the call instead of sending the system prompt", async () => {
    const longPrompt = "You are a helpful support agent. ".repeat(100);
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: longPrompt, greeting: "Hello!",
        languageCodes: ["en", "ru"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    await startBridge(ctx);
    const opts = ctx.openStt.mock.calls[0][0];
    expect(opts.prompt).toBeTypeOf("string");
    expect(opts.prompt!.length).toBeLessThanOrEqual(1750);
    expect(opts.prompt).toContain("Live phone call with an AI voice agent named support.");
    expect(opts.prompt).toContain("The caller may speak: en, ru.");
    expect(opts.prompt).not.toContain("helpful support agent");
    expect(opts.languageCodes).toEqual([]);
  });

  it("does not steer STT for a single-language agent and rejects other languages as unsupported", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: ["en"], keyterms: [], maxDurationSeconds: 180,
      },
    });
    ctx.llmEvents.push({ type: "text", text: "English reply." }, { type: "done" });
    const bridge = await startBridge(ctx);
    const opts = ctx.openStt.mock.calls[0][0];
    expect(opts.languageCodes).toEqual([]);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "привет", end_of_turn: true,
      language_code: "ru", language_confidence: 0.9, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(1));
    expect(ctx.chatMessages[0][0].content).toContain("If that language is unclear, reply in English.");
    await vi.waitFor(() => expect(ctx.ttsSpeaks).toContainEqual({ language: "en", text: "English reply." }));
    expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        detectedLanguage: "ru", reason: "unsupported", language: "en",
      }),
      "byo language decision",
    );
  });

  it("omits expected languages from the STT prompt when the agent has none", async () => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: [], keyterms: [], maxDurationSeconds: 180,
      },
    });
    await startBridge(ctx);
    const opts = ctx.openStt.mock.calls[0][0];
    expect(opts.prompt).toBe("Live phone call with an AI voice agent named support. The agent's opening line: \"Hello!\". The caller may speak any language.");
    expect(opts.languageCodes).toEqual([]);
  });

  it("sanitizes markdown and URLs before sending LLM text to TTS", async () => {
    const ctx = baseDeps();
    ctx.llmEvents.push({ type: "text", text: "Visit [our site](https://example.com). " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "where", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "Visit our site.")).toBe(true));
  });

  it("logs first-media latency when TTS emits the first audio chunk", async () => {
    const ctx = baseDeps({
      openTts: vi.fn(async (opts: TtsOptions) => ({
        speak: () => opts.onAudio("AUDIO"),
        whenIdle: () => Promise.resolve(),
        cancel: vi.fn(),
        close: vi.fn(),
      })),
    });
    ctx.llmEvents.push({ type: "text", text: "Hello back." }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "hello", end_of_turn: true, turn_order: 3,
    })));

    await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: "call-1",
        turnOrder: 3,
        languageCode: "en",
        ttsFirstAudioMs: 0,
        eotToFirstMediaMs: 0,
        ttsProvider: "assemblyai",
        ttsLanguage: "en",
      }),
      "byo first media",
    ));
  });

  it("updates STT agent context only after the reply finishes playing", async () => {
    const ctx = baseDeps();
    ctx.llmEvents.push({ type: "text", text: "Your order is ready." }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const sttSession = ctx.openStt.mock.results[0].value;
    sttSession._ws.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "is it ready", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "Your order is ready.")).toBe(true));
    expect(sttSession.update).not.toHaveBeenCalled();

    await ctx.finishTts();
    await vi.waitFor(() => expect(ctx.marks).toContain("reply-1"));
    expect(sttSession.update).not.toHaveBeenCalled();
    bridge.mark("reply-1");
    await vi.waitFor(() => expect(sttSession.update).toHaveBeenCalledWith({
      agentContext: "Your order is ready.",
    }));
  });

  it("does not commit a reply as heard when TTS fails mid-playback", async () => {
    let reportError: ((err: Error) => void) | undefined;
    const spoken: string[] = [];
    let pending = 0;
    const idleWaiters: Array<() => void> = [];
    const ctx = baseDeps({
      openTts: vi.fn(async (opts: TtsOptions & { onError?: (err: Error) => void }) => {
        reportError = opts.onError;
        return {
          speak: (text: string) => { spoken.push(text); pending += 1; },
          whenIdle: () => pending === 0
            ? Promise.resolve()
            : new Promise<void>((resolve) => idleWaiters.push(resolve)),
          cancel: () => {},
          close: () => {
            pending = 0;
            for (const resolve of idleWaiters.splice(0)) resolve();
          },
        };
      }),
    });
    ctx.llmEvents.push({ type: "text", text: "Your answer here." }, { type: "done" });
    await startBridge(ctx);
    const sttSession = ctx.openStt.mock.results[0].value;
    sttSession._ws.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "question", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(spoken).toContain("Your answer here."));
    expect(reportError).toBeTypeOf("function");

    // The failed session's close() settles whenIdle() with an empty queue.
    reportError?.(new Error("TTS died"));
    await new Promise((r) => setTimeout(r, 50));

    expect(ctx.marks).not.toContain("reply-1");
    expect(sttSession.update).not.toHaveBeenCalledWith({ agentContext: "Your answer here." });

    // The unanswered user turn is marked interrupted on the next turn.
    sttSession._ws.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "again", end_of_turn: true, turn_order: 2,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(2));
    expect(ctx.chatMessages[1].some((m) => m.role === "assistant" && m.content === "(answer interrupted)")).toBe(true);
  });

  it("accepts a short turn after a TTS error leaves the agent idle", async () => {
    const ctx = baseDeps({
      openTts: vi.fn(async (opts: TtsOptions) => ({
        speak: () => opts.onError(new Error("boom")),
        whenIdle: () => Promise.resolve(),
        cancel: vi.fn(),
        close: vi.fn(),
      })),
    });
    ctx.llmEvents.push({ type: "text", text: "Hi there." }, { type: "done" });
    await startBridge(ctx);
    const stt = ctx.openStt.mock.results[0].value._ws;

    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "hello", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(1));
    await vi.waitFor(() => expect((ctx.deps.log.error as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2));

    // "ok" is a backchannel only while the agent is still speaking.
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "ok", end_of_turn: true, turn_order: 2,
    })));
    await vi.waitFor(() => expect(ctx.chatMessages).toHaveLength(2));
  });

  it("warns when STT reports an unknown language code", async () => {
    const ctx = baseDeps();
    await startBridge(ctx);
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "ciao", end_of_turn: true,
      language_code: "xx", language_confidence: 0.9, turn_order: 4,
    })));
    await vi.waitFor(() => expect(ctx.deps.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ callId: "call-1", detectedLanguage: "xx" }),
      "Unknown STT language code; using English name",
    ));
  });

  it("does not add an interrupted reply to STT agent context", async () => {
    const ctx = baseDeps();
    ctx.llmEvents.push({ type: "text", text: "This reply is interrupted." }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const sttSession = ctx.openStt.mock.results[0].value;
    sttSession._ws.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "tell me", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "This reply is interrupted.")).toBe(true));

    bridge.speechStarted();
    await Promise.resolve();

    expect(sttSession.update).not.toHaveBeenCalled();
  });

  it("barge-in (SpeechStarted) clears, cancels TTS, aborts LLM", async () => {
    let llmSignal: AbortSignal | null = null;
    const ctx = baseDeps({
      chat: async function* (opts: { signal: AbortSignal }) {
        llmSignal = opts.signal;
        yield { type: "text", text: "A long reply. " };
        await new Promise<void>((resolve) => opts.signal.addEventListener("abort", () => resolve(), { once: true }));
      },
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "x", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(llmSignal).not.toBeNull());
    bridge.speechStarted();
    expect(ctx.clears).toContain("clear");
    expect(ctx.ttsCancels).toContain("en");
    expect(llmSignal?.aborted).toBe(true);
  });

  it("aborts a pending LLM when speech starts before TTS audio", async () => {
    let llmSignal: AbortSignal | null = null;
    const ctx = baseDeps({
      chat: async function* (opts: { signal: AbortSignal }) {
        llmSignal = opts.signal;
        await new Promise<void>((resolve) => opts.signal.addEventListener("abort", () => resolve(), { once: true }));
      },
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "please wait", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(llmSignal).not.toBeNull());

    bridge.speechStarted();

    expect(llmSignal?.aborted).toBe(true);
    expect(ctx.clears).not.toContain("clear");
  });

  it("logs a skipped reply when barge-in aborts LLM streaming", async () => {
    let llmSignal: AbortSignal | null = null;
    const ctx = baseDeps({
      chat: async function* (opts: { signal: AbortSignal }) {
        llmSignal = opts.signal;
        yield { type: "text", text: "A long answer. " };
        await new Promise<void>((resolve) => opts.signal.addEventListener("abort", () => resolve(), { once: true }));
        throw new Error("fetch aborted");
      },
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "tell me", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(llmSignal).not.toBeNull());
    bridge.speechStarted();
    await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
      { callId: "call-1", turnOrder: 1, reason: "interrupted" },
      "byo reply skipped",
    ));
  });

  it("end_call tool_call → goodbye + teardown", async () => {
    const ctx = baseDeps();
    ctx.llmEvents.push({
      type: "tool_call", id: "tc1", name: "end_call", args: JSON.stringify({ message: "Bye!" }),
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "goodbye", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "Bye!")).toBe(true));
    await ctx.finishTts();
    await vi.waitFor(() => expect(ctx.marks).toContain("goodbye"));
    bridge.mark("goodbye");
    await vi.waitFor(() => expect(ctx.deps.onEnd).toHaveBeenCalledWith("end_call"));
    expect(ctx.ttsCloses.some((c) => c === "close:en")).toBe(true);
  });

  it("end_call speaks one message", async () => {
    const ctx = baseDeps();
    ctx.llmEvents.push(
      { type: "text", text: "Bye bye." },
      { type: "tool_call", id: "tc1", name: "end_call", args: JSON.stringify({ message: "See you" }) },
    );
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "goodbye", end_of_turn: true, turn_order: 1,
    })));
    await ctx.finishTts();

    // The old path waits for a reply mark before goodbye; the fixed path skips it.
    const acknowledged = new Set(["greeting"]);
    await vi.waitFor(async () => {
      await ctx.finishTts();
      for (const name of ctx.marks) {
        if (!acknowledged.has(name)) {
          acknowledged.add(name);
          bridge.mark(name);
        }
      }
      expect(ctx.deps.onEnd).toHaveBeenCalledWith("end_call");
    });

    const spoken = ctx.ttsSpeaks.map((s) => s.text);
    expect(spoken).toContain("See you");
    expect(spoken).not.toContain("Bye bye.");
  });

  it("end_call still speaks its message when the socket rejects clear", async () => {
    const ctx = baseDeps();
    ctx.deps.sender = {
      ...ctx.deps.sender,
      clear: () => { throw new Error("socket gone"); },
    };
    ctx.llmEvents.push({
      type: "tool_call", id: "tc1", name: "end_call", args: JSON.stringify({ message: "See you" }),
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "goodbye", end_of_turn: true, turn_order: 1,
    })));
    await ctx.finishTts();

    const acknowledged = new Set(["greeting"]);
    await vi.waitFor(async () => {
      await ctx.finishTts();
      for (const name of ctx.marks) {
        if (!acknowledged.has(name)) {
          acknowledged.add(name);
          bridge.mark(name);
        }
      }
      expect(ctx.deps.onEnd).toHaveBeenCalled();
    });

    const spoken = ctx.ttsSpeaks.map((s) => s.text);
    expect(spoken).toContain("See you");
    expect(spoken).not.toContain("Sorry, I'm having trouble. Goodbye.");
    expect(ctx.deps.onEnd).toHaveBeenCalledWith("end_call");
    expect(ctx.deps.onEnd).not.toHaveBeenCalledWith("llm-error");
  });

  it.each([
    { code: "it", caller: "arrivederci", goodbye: "Arrivederci." },
    { code: "ru", caller: "до свидания", goodbye: "До свидания." },
  ])("end_call without a message speaks a localized goodbye in $code", async ({ code, caller, goodbye }) => {
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "Be helpful.", greeting: "Hello!",
        languageCodes: [code], keyterms: [], maxDurationSeconds: 180,
      },
    });
    ctx.llmEvents.push({ type: "tool_call", id: "tc1", name: "end_call", args: "{}" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: caller, end_of_turn: true, language_code: code, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === goodbye)).toBe(true));
    await ctx.finishTts();
    await vi.waitFor(() => expect(ctx.marks).toContain("goodbye"));
    bridge.mark("goodbye");
    await vi.waitFor(() => expect(ctx.deps.onEnd).toHaveBeenCalledWith("end_call"));
  });

  it("keeps the call alive when every greeting TTS open fails", async () => {
    const terminate = vi.fn();
    const ctx = baseDeps({
      openStt: vi.fn(() => ({ sendAudio: vi.fn(), update: vi.fn(), terminate })),
      openTts: vi.fn(async () => { throw new Error("TTS unavailable"); }),
    });
    const bridge = createByoBridge(ctx.deps);

    await expect(bridge.start()).resolves.toBeUndefined();

    expect(terminate).not.toHaveBeenCalled();
    expect(ctx.deps.onEnd).not.toHaveBeenCalled();
    expect(ctx.deps.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ callId: "call-1" }),
      "Greeting TTS unavailable; continuing call without greeting audio",
    );
  });

  it("logs a skipped reply when TTS cannot open", async () => {
    const ctx = baseDeps({
      openTts: vi.fn(async () => { throw new Error("TTS unavailable"); }),
    });
    const bridge = createByoBridge(ctx.deps);
    await bridge.start();
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "hello", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
      { callId: "call-1", turnOrder: 1, reason: "tts-unavailable" },
      "byo reply skipped",
    ));
  });

  it("logs a skipped reply when the LLM returns no spoken answer", async () => {
    const ctx = baseDeps();
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "hello", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
      { callId: "call-1", turnOrder: 1, reason: "empty-answer" },
      "byo reply skipped",
    ));
    expect(ctx.deps.log.info).toHaveBeenCalledWith(
      expect.objectContaining({ callId: "call-1", turnOrder: 1 }),
      "byo reply",
    );
  });

  it("logs a skipped reply when the LLM stream fails", async () => {
    const ctx = baseDeps({
      chat: async function* () {
        throw new Error("LLM unavailable");
      },
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "hello", end_of_turn: true, turn_order: 1,
    })));
    await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
      { callId: "call-1", turnOrder: 1, reason: "llm-error" },
      "byo reply skipped",
    ));
    await vi.waitFor(() => expect(ctx.deps.log.error).toHaveBeenCalledWith(
      { callId: "call-1", err: "Error: LLM unavailable" },
      "LLM reply failed",
    ));
  });

  it("refuses a configured Gemini pipeline when the platform key is missing", async () => {
    const ctx = baseDeps({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      config: {
        aaiStreamingHost: "streaming.assemblyai.com", aaiTtsHost: "tts.us.assemblyai.com",
        aaiSttMode: "balanced", aaiVoiceFocus: true, assemblyAiApiKey: "aai-key", geminiPlatformApiKey: "",
      },
    });
    const bridge = createByoBridge(ctx.deps);

    await expect(bridge.start()).rejects.toThrow("GEMINI_PLATFORM_API missing");
    expect(ctx.deps.onEnd).toHaveBeenCalledWith("start-error");
  });

  it("refuses a custom LLM URL that is not a public HTTPS endpoint", async () => {
    const ctx = baseDeps({
      llm: { base_url: "https://127.0.0.1/v1", model: "private", api_key: "key" },
    });
    const bridge = createByoBridge(ctx.deps);

    await expect(bridge.start()).rejects.toThrow("public host");
    expect(ctx.openStt).not.toHaveBeenCalled();
    expect(ctx.deps.onEnd).toHaveBeenCalledWith("start-error");
  });

  it("does not end the call when Gemini TTS open/speak fails", async () => {
    let reportError: ((err: Error) => void) | undefined;
    const ctx = baseDeps({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      openTts: vi.fn(async (opts: TtsOptions & { onError?: (err: Error) => void }) => {
        reportError = opts.onError;
        return {
          speak: vi.fn(), whenIdle: () => Promise.resolve(), cancel: vi.fn(), close: vi.fn(),
        };
      }),
    });
    await startBridge(ctx);
    expect(reportError).toBeTypeOf("function");

    const err = new Error("Gemini TTS 401: unauthorized");
    reportError?.(err);

    expect(ctx.deps.onEnd).not.toHaveBeenCalled();
    expect(ctx.deps.log.error).toHaveBeenCalledWith(
      { callId: "call-1", err },
      "TTS runtime error: Error: Gemini TTS 401: unauthorized",
    );
  });

  it("re-opens the selected provider for the same reply after a runtime error", async () => {
    const opened: string[] = [];
    const sessions: Array<{ speak: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
    let geminiError: ((err: Error) => void) | undefined;
    const ctx = baseDeps({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      openTts: vi.fn(async (opts: TtsOptions & { onError?: (err: Error) => void }) => {
        opened.push(opts.provider);
        const session = {
          speak: vi.fn(), whenIdle: () => Promise.resolve(), cancel: vi.fn(), close: vi.fn(),
        };
        sessions.push(session);
        if (opts.provider === "gemini") geminiError = opts.onError;
        return session;
      }),
    });
    ctx.llmEvents.push({ type: "text", text: "Ciao!" }, { type: "done" });
    await startBridge(ctx);
    expect(opened).toEqual(["gemini"]);

    geminiError?.(new Error("Gemini TTS 401: unauthorized"));
    expect(sessions[0].close).toHaveBeenCalledOnce();
    expect(ctx.deps.onEnd).not.toHaveBeenCalledWith("tts-error");

    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "ciao", end_of_turn: true, turn_order: 1,
    })));

    // Same provider re-opened; no implicit cross-provider fallback.
    await vi.waitFor(() => expect(opened).toEqual(["gemini", "gemini"]));
    expect(opened).not.toContain("assemblyai");
    await vi.waitFor(() => expect(sessions[1].speak).toHaveBeenCalledWith("Ciao!"));
  });

  it("does not fall back to English AssemblyAI when the selected provider has failed", async () => {
    let geminiError: ((err: Error) => void) | undefined;
    const opened: Array<{ provider: string; language: string }> = [];
    const ctx = baseDeps({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      agent: {
        name: "support", systemPrompt: "Ты полезный.", greeting: "Здравствуйте!",
        languageCodes: ["ru"], keyterms: [], maxDurationSeconds: 180,
      },
      openTts: vi.fn(async (opts: TtsOptions & { onError?: (err: Error) => void }) => {
        opened.push({ provider: opts.provider, language: opts.language });
        if (opts.provider === "gemini") geminiError = opts.onError;
        return { speak: vi.fn(), whenIdle: () => Promise.resolve(), cancel: vi.fn(), close: vi.fn() };
      }),
    });
    await startBridge(ctx);
    expect(opened).toEqual([{ provider: "gemini", language: "ru" }]);

    geminiError?.(new Error("Gemini TTS 401: unauthorized"));

    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript: "привет", end_of_turn: true, turn_order: 1,
    })));

    await vi.waitFor(() => expect(opened).toHaveLength(2));
    // Selected provider re-opened; no last-resort English AssemblyAI.
    expect(opened[1]).toEqual({ provider: "gemini", language: "ru" });
    expect(opened.some((o) => o.provider === "assemblyai")).toBe(false);
    expect(ctx.deps.log.warn).not.toHaveBeenCalledWith(
      expect.anything(),
      "All TTS providers failed; using English AssemblyAI",
    );
  });

  it("tears down when max duration is reached", async () => {
    vi.useFakeTimers();
    const ctx = baseDeps({
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: ["en"], keyterms: [], maxDurationSeconds: 60,
      },
    });
    await startBridge(ctx);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(ctx.deps.onEnd).toHaveBeenCalledWith("max-duration");
  });

  it("STT close tears down the bridge", async () => {
    const ctx = baseDeps();
    const bridge = await startBridge(ctx);
    const stt = ctx.openStt.mock.results[0].value._ws;
    stt.emit("close", 1000, Buffer.from(""));
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.deps.onEnd).toHaveBeenCalledWith("stt-close");
    expect(ctx.ttsCloses.some((c) => c === "close:en")).toBe(true);
  });

  it("STT errors tear down the bridge without waiting for a close frame", async () => {
    let reportError: ((err: Error) => void) | undefined;
    const ctx = baseDeps({
      openStt: vi.fn((opts: SttOptions) => {
        reportError = opts.onError ? (err) => opts.onError?.(err) : undefined;
        return { sendAudio: vi.fn(), update: vi.fn(), terminate: vi.fn() };
      }),
    });
    await startBridge(ctx);
    expect(reportError).toBeTypeOf("function");

    reportError?.(new Error("STT failed"));

    expect(ctx.deps.onEnd).toHaveBeenCalledWith("stt-error");
  });
  it("switching pipeline keeps both voices (ttsVoices per pipelineId, no legacy fallback)", async () => {
    const base = baseDeps();
    const ttsVoices = { default: "aai-mary", tts_a: "aai-eve", tts_b: "aai-alba" };
    const agent = { ...base.deps.agent, ttsVoices, ttsConfigId: "tts_b" };

    // pipeline tts_b selected -> its own voice
    let ctx = baseDeps({ agent });
    await startBridge(ctx);
    expect(ctx.openTts.mock.calls[0]?.[0]?.voice).toBe("aai-alba");

    // switching pipeline to tts_a keeps tts_a's voice; tts_b untouched
    ctx = baseDeps({ agent: { ...agent, ttsConfigId: "tts_a" } });
    await startBridge(ctx);
    expect(ctx.openTts.mock.calls[0]?.[0]?.voice).toBe("aai-eve");

    // default pipeline id when no ttsConfigId
    ctx = baseDeps({ agent: { ...agent, ttsConfigId: null } });
    await startBridge(ctx);
    expect(ctx.openTts.mock.calls[0]?.[0]?.voice).toBe("aai-mary");

    // pipeline without a ttsVoices entry -> no legacy `voice` fallback; adapter default
    ctx = baseDeps({ agent: { ...agent, ttsConfigId: "tts_missing" } });
    await startBridge(ctx);
    expect(ctx.openTts.mock.calls[0]?.[0]?.voice).not.toBe("aai-mary");
  });
});


describe("Task 8: per-pipeline wiring", () => {
  it("ttsFor passes `params`, `pipelineId`; per-pipeline voice `ttsVoices[pipelineId] ?? null`", async () => {
    const ctx = baseDeps({
      params: { host: "tts.example.com", wordBoundaries: false }, // TtsConfig.params
      pipelineId: "t1",
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      agent: { name: "s", systemPrompt: "p", greeting: "g", ttsVoices: { t1: "aai-eve" }, keyterms: [], languageCodes: ["en"], maxDurationSeconds: 180 },
    });
    await startBridge(ctx);
    const opts = ctx.openTts.mock.calls[0]?.[0];
    expect(opts?.params).toMatchObject({ host: "tts.example.com", wordBoundaries: false });
    expect(opts?.pipelineId).toBe("t1");
    expect(opts?.voice).toBe("aai-eve"); // ttsVoices[pipelineId]
  });

  it("`ttsVoices[pipelineId] ?? null` falls back to adapter default; no legacy `voice`", async () => {
    const ctx = baseDeps({
      agent: { name: "s", systemPrompt: "p", greeting: "g", ttsVoices: { other: "aai-eve" }, keyterms: [], languageCodes: ["en"], maxDurationSeconds: 180 },
    });
    await startBridge(ctx);
    expect(ctx.openTts.mock.calls[0]?.[0]?.voice).not.toBe("aai-mary");
  });

  it("appends resolved `fallbackPipeline` only when allowCrossProviderFallback", async () => {
    const opened: string[] = [];
    const session = { speak: vi.fn(), whenIdle: () => Promise.resolve(), cancel: vi.fn(), close: vi.fn() };
    const ctx = baseDeps({
      allowCrossProviderFallback: true,
      fallbackPipelineId: "f1",
      fallbackPipeline: { provider: "gemini", modelId: "gemini-3.8-flash-tts", params: {}, pipelineId: "f1", allowCrossProviderFallback: true, fallbackPipelineId: null },
      openTts: vi.fn(async (opts: { provider: string }) => {
        opened.push(opts.provider);
        if (opts.provider === "assemblyai") throw new Error("AAI down");
        return session;
      }),
    });
    await startBridge(ctx);
    expect(opened).toEqual(["assemblyai", "gemini"]); // explicit fallback pipeline
  });
});

describe("Task 9: answer-language -> adapter languageMode", () => {
  const emitTurn = (stt: { emit: (ev: string, ...a: unknown[]) => void }, transcript: string, languageCode: string | null, turnOrder = 1) =>
    stt.emit("message", Buffer.from(JSON.stringify({
      type: "Turn", transcript, end_of_turn: true, language_code: languageCode, turn_order: turnOrder,
    })));

  it("pinned mismatch closes + reopens pinned session with correct language + voice; no mismatched text", async () => {
    const ctx = baseDeps({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      params: { wordBoundaries: false }, // per-pipeline params preserved on reopen
      agent: { name: "s", systemPrompt: "p", greeting: "g", ttsVoices: { default: "aai-mary" }, keyterms: [], languageCodes: ["en", "it"], maxDurationSeconds: 180 },
    });
    // first LLM sentence is not Italian -> answerLanguage falls back to en -> pinned reopen
    ctx.llmEvents.push({ type: "text", text: "Я тебя не расслышал. " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    emitTurn(stt, "Ciao, come stai?", "it");
    // route is Italian -> pinned session opened `it`
    await vi.waitFor(() => expect(ctx.openTts.mock.calls.some((c) => c[0]?.language === "it")).toBe(true));
    // pinned mismatch reopened on `en`, after closing `it`
    await vi.waitFor(() => expect(ctx.ttsCloses).toContain("close:it"));
    // pipeline-1 guard: raw Russian text is NOT sent to the en voice;
    // a short fallback phrase is spoken instead (once), log records the mismatch
    const fallback = "Sorry, I don't have a voice for that language yet — I can continue in English.";
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.language === "en" && s.text === fallback)).toBe(true));
    expect(ctx.ttsSpeaks.some((s) => s.text === "Я тебя не расслышал.")).toBe(false);
    const info = ctx.deps.log.info as ReturnType<typeof vi.fn>;
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ answerLanguage: "en", ttsLanguage: "en" }),
      "tts-mismatch-fallback",
    );
    // never sent mismatched text to the pinned `it` session
    expect(ctx.ttsSpeaks.some((s) => s.language === "it" && s.text === "Я тебя не расслышал.")).toBe(false);
    // no cross-pipeline effects: only selected pinned pipeline, no implicit cross-provider fallback
    expect(ctx.openTts.mock.calls.every((c) => c[0]?.provider === "assemblyai")).toBe(true);
    // per-pipeline voice preserved across reopen
    const reopened = ctx.openTts.mock.calls.filter((c) => c[0]?.language === "en").map((c) => c[0]?.voice);
    expect(reopened.every((v) => v === "aai-mary")).toBe(true);
  });

  it("pipeline-1 guard: multi-sentence unspeakable answer speaks the fallback once, drops the rest", async () => {
    const ctx = baseDeps({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: [], maxDurationSeconds: 180 },
    });
    ctx.llmEvents.push(
      { type: "text", text: "Минск в Беларуси. " },
      { type: "text", text: "Он является столицей. " },
      { type: "done" },
    );
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    emitTurn(stt, "Где Минск?", "ru");
    const fallback = "Sorry, I don't have a voice for that language yet — I can continue in English.";
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === fallback)).toBe(true));
    expect(ctx.ttsSpeaks.filter((s) => s.text.includes("Минск") || s.text.includes("столицей"))).toEqual([]);
    expect(ctx.ttsSpeaks.filter((s) => s.text === fallback)).toHaveLength(1);
    expect(ctx.openTts.mock.calls.every((c) => c[0]?.provider === "assemblyai")).toBe(true);
  });

  it("pipeline 1: leading language tag selects the pinned TTS session and is never spoken", async () => {
    const ctx = baseDeps({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: [], maxDurationSeconds: 180 },
    });
    // STT mislabels German as Russian (confidence 1.0) but the model obeys the tag contract
    ctx.llmEvents.push({ type: "text", text: "[de] " }, { type: "text", text: "Heute ist Mittwoch. " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    emitTurn(stt, "Welcher Tag ist heute?", "ru");
    await vi.waitFor(() => expect(ctx.openTts.mock.calls.some((c) => c[0]?.language === "de")).toBe(true));
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.language === "de" && s.text === "Heute ist Mittwoch.")).toBe(true));
    expect(ctx.ttsSpeaks.some((s) => s.text.includes("[de]"))).toBe(false);
    expect(ctx.chatMessages[0][0].content).toContain("Start your reply with the language tag");
  });

  it("pipeline 1: a tag split across streamed chunks is still recognized", async () => {
    const ctx = baseDeps({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: [], maxDurationSeconds: 180 },
    });
    ctx.llmEvents.push({ type: "text", text: "[" }, { type: "text", text: "d" }, { type: "text", text: "e] Guten Tag. " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    emitTurn(stt, "Hallo", "en");
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.language === "de" && s.text === "Guten Tag.")).toBe(true));
    expect(ctx.ttsSpeaks.some((s) => s.text.includes("[d"))).toBe(false);
  });

  it("pipeline 1: invalid tag falls back to the speakability check", async () => {
    const ctx = baseDeps({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: [], maxDurationSeconds: 180 },
    });
    ctx.llmEvents.push({ type: "text", text: "[ru] Привет. " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    emitTurn(stt, "privet", "ru");
    const fallback = "Sorry, I don't have a voice for that language yet — I can continue in English.";
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === fallback)).toBe(true));
    expect(ctx.ttsSpeaks.some((s) => s.text.includes("[ru]"))).toBe(false);
  });

  it("pipeline-1 guard does not replace a valid English translation for a Russian caller", async () => {
    const ctx = baseDeps({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: [], maxDurationSeconds: 180 },
    });
    ctx.llmEvents.push({ type: "text", text: "Minsk is the capital of Belarus. " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    emitTurn(stt, "Где Минск?", "ru");
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "Minsk is the capital of Belarus.")).toBe(true));
    expect(ctx.ttsSpeaks.some((s) => s.text.includes("don't have a voice"))).toBe(false);
  });

  it("pipeline-1 guard works even when the pinned session is already en (no reopen)", async () => {
    const ctx = baseDeps({
      provider: "assemblyai",
      modelId: "assemblyai-tts-1",
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: [], maxDurationSeconds: 180 },
    });
    ctx.llmEvents.push({ type: "text", text: "Минск в Беларуси. " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    const closesBefore = ctx.ttsCloses.length;
    emitTurn(stt, "hello", "en");
    const fallback = "Sorry, I don't have a voice for that language yet — I can continue in English.";
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === fallback)).toBe(true));
    expect(ctx.ttsSpeaks.some((s) => s.text.includes("Минск"))).toBe(false);
    expect(ctx.ttsCloses.length).toBe(closesBefore);
  });

  it("auto (Gemini) logs only; no reopen", async () => {
    const ctx = baseDeps({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: ["en"], maxDurationSeconds: 180 },
    });
    ctx.llmEvents.push({ type: "text", text: "Я тебя не расслышал. " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const opensBefore = ctx.openTts.mock.calls.length;
    const closesBefore = ctx.ttsCloses.length;
    const stt = ctx.openStt.mock.results[0].value._ws;
    emitTurn(stt, "hello", "en");
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "Я тебя не расслышал.")).toBe(true));
    await ctx.finishTts();
    bridge.mark("reply-1");
    // auto mode logs answer language but never reopens a session
    const info = ctx.deps.log.info as ReturnType<typeof vi.fn>;
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ languageMode: "auto", answerLanguage: "en" }),
      "byo answer language",
    );
    expect(ctx.openTts.mock.calls.length).toBe(opensBefore);
    expect(ctx.ttsCloses.length).toBe(closesBefore);
    // no cross-pipeline effects: only selected auto pipeline
    expect(ctx.openTts.mock.calls.every((c) => c[0]?.provider === "gemini")).toBe(true);
  });

  it("ambiguous Latin keeps route; unsupported -> en", async () => {
    const ctx = baseDeps({
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: ["en", "it"], maxDurationSeconds: 180 },
    });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const info = ctx.deps.log.info as ReturnType<typeof vi.fn>;
    const stt = ctx.openStt.mock.results[0].value._ws;
    // Latin-scripted answer that isn't provably Italian -> keep route `it`
    ctx.llmEvents.push({ type: "text", text: "Dove si trova la città di Minsk? " }, { type: "done" });
    emitTurn(stt, "Ciao", "it", 1);
    await vi.waitFor(() => expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ routeLanguage: "it", answerLanguage: "it", ttsLanguage: "it" }),
      "byo answer language",
    ));
    // non-latin script -> answerLanguage unsupported -> en
    ctx.llmEvents.length = 0;
    ctx.llmEvents.push({ type: "text", text: "Я тебя не расслышал. " }, { type: "done" });
    emitTurn(stt, "Ciao", "it", 2);
    await vi.waitFor(() => expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ answerLanguage: "en", ttsLanguage: "en" }),
      "byo answer language",
    ));
  });

  it("logs routeLanguage, answerLanguage, ttsLanguage separately; route unchanged", async () => {
    const ctx = baseDeps({
      agent: { name: "s", systemPrompt: "p", greeting: "g", keyterms: [], languageCodes: ["en", "it"], maxDurationSeconds: 180 },
    });
    ctx.llmEvents.push({ type: "text", text: "Dove si trova la città di Minsk? " }, { type: "done" });
    const bridge = await startBridge(ctx);
    await finishPlayback(ctx, bridge, "greeting");
    const stt = ctx.openStt.mock.results[0].value._ws;
    emitTurn(stt, "Ciao", "it");
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s.text === "Dove si trova la città di Minsk?")).toBe(true));
    await ctx.finishTts();
    bridge.mark("reply-1");
    const info = ctx.deps.log.info as ReturnType<typeof vi.fn>;
    // separate `byo answer language` event
    const al = info.mock.calls.find((c) => c[1] === "byo answer language")?.[0];
    expect(al).toMatchObject({ routeLanguage: "it", answerLanguage: "it", ttsLanguage: "it" });
    expect(Object.keys(al)).toEqual(expect.arrayContaining(["routeLanguage", "answerLanguage", "ttsLanguage"]));
    // separate `byo reply` fields
    await vi.waitFor(() => expect(info.mock.calls.some((c) => c[1] === "byo reply")).toBe(true));
    const reply = info.mock.calls.find((c) => c[1] === "byo reply")?.[0];
    expect(reply).toMatchObject({ languageCode: "it", routeLanguage: "it", answerLanguage: "it", ttsLanguage: "it" });
  });
});