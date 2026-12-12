import { describe, expect, it, vi } from "vitest";
import { createByoBridge, type BridgeDeps, type TtsLike } from "../src/voice/byoBridge.js";
import type { LlmEvent } from "../src/voice/llm/chat.js";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    agent: { findUnique: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

import { bridgeAgentUsable, loadBridgeAgent } from "../src/routes/twilioMedia.routes.js";

type Handler = (...args: unknown[]) => void;

class FakeWs {
  readyState = 1;
  sent: unknown[] = [];
  url = "";
  private handlers = new Map<string, Handler[]>();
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

type ChatOptions = Parameters<NonNullable<BridgeDeps["chat"]>>[0];

function baseDeps(overrides: Partial<BridgeDeps> = {}) {
  const ttsSpeaks: string[] = [];
  const marks: string[] = [];
  const rounds: LlmEvent[][] = [];
  const chatCalls: ChatOptions[] = [];
  const idleWaiters: Array<() => void> = [];

  const finishTts = async () => {
    for (const resolve of idleWaiters.splice(0)) resolve();
    await Promise.resolve();
  };

  const openStt = vi.fn((opts: Parameters<NonNullable<BridgeDeps["openStt"]>>[0]) => {
    const ws = new FakeWs();
    ws.url = "wss://x/v3/ws";
    ws.on("message", (data: unknown) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "Turn" && opts.onTurn) {
          opts.onTurn({
            transcript: String(msg.transcript ?? ""),
            endOfTurn: msg.end_of_turn === true,
            languageCode: msg.language_code ? String(msg.language_code) : null,
            languageConfidence: typeof msg.language_confidence === "number" ? msg.language_confidence : null,
            turnOrder: Number(msg.turn_order ?? 1),
          });
        }
      } catch { /* ignore */ }
    });
    return { sendAudio: () => {}, update: vi.fn(), terminate: vi.fn(), _ws: ws };
  });

  const openTts = vi.fn(async (): Promise<TtsLike> => ({
    speak: (text: string) => { ttsSpeaks.push(text); },
    whenIdle: () => new Promise<void>((resolve) => { idleWaiters.push(resolve); }),
    cancel: () => { void finishTts(); },
    close: () => { void finishTts(); },
  }));

  const deps: BridgeDeps = {
    agent: {
      name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
      languageCodes: ["en"], keyterms: [], maxDurationSeconds: 180,
      agentId: "a1", businessId: "b1",
    },
    callId: "call-1",
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    sender: { media: () => {}, clear: () => {}, mark: (name: string) => { marks.push(name); } },
    config: {
      aaiStreamingHost: "streaming.assemblyai.com", aaiTtsHost: "tts.us.assemblyai.com",
      aaiSttMode: "balanced", aaiVoiceFocus: true, assemblyAiApiKey: "aai-key", geminiPlatformApiKey: "",
    },
    llm: { base_url: "https://llm-gateway.assemblyai.com/v1", model: "gemini-3.6-flash", api_key: "key" },
    provider: "assemblyai" as const, modelId: "assemblyai-tts-1",
    onEnd: vi.fn(),
    openStt,
    openTts,
    chat: async function* (opts: ChatOptions) {
      chatCalls.push(opts);
      const round = rounds[chatCalls.length - 1] ?? [{ type: "done" as const }];
      for (const event of round) yield event;
    },
    now: () => 1000,
    ...overrides,
  };

  return { deps, openStt, openTts, ttsSpeaks, marks, rounds, chatCalls, finishTts };
}

async function driveTurn(ctx: ReturnType<typeof baseDeps>, transcript = "hello") {
  const bridge = createByoBridge(ctx.deps);
  await bridge.start();
  await ctx.finishTts();
  await vi.waitFor(() => expect(ctx.marks).toContain("greeting"));
  bridge.mark("greeting");
  const stt = ctx.openStt.mock.results[0].value._ws as FakeWs;
  stt.emit("message", Buffer.from(JSON.stringify({
    type: "Turn", transcript, end_of_turn: true, turn_order: 1,
  })));
  return bridge;
}

describe("bridge CRM tool wiring", () => {
  it("exposes the CRM tool schemas only when the agent is bound to a business", async () => {
    const bound = baseDeps({ executeCrmTool: vi.fn(async () => ({ ok: true, data: {} })) } as Partial<BridgeDeps>);
    bound.rounds.push([{ type: "text", text: "Hi." }, { type: "done" }]);
    await driveTurn(bound);
    await vi.waitFor(() => expect(bound.chatCalls.length).toBeGreaterThan(0));
    const names = (bound.chatCalls[0].tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(names).toContain("end_call");
    expect(names).toContain("list_contacts");
    expect(names).toContain("create_appointment");

    const unbound = baseDeps({
      executeCrmTool: vi.fn(async () => ({ ok: true, data: {} })),
      agent: {
        name: "support", systemPrompt: "You are helpful.", greeting: "Hello!",
        languageCodes: ["en"], keyterms: [], maxDurationSeconds: 180,
        agentId: "a1", businessId: null,
      },
    });
    unbound.rounds.push([{ type: "text", text: "Hi." }, { type: "done" }]);
    await driveTurn(unbound);
    await vi.waitFor(() => expect(unbound.chatCalls.length).toBeGreaterThan(0));
    const unboundNames = (unbound.chatCalls[0].tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(unboundNames).toEqual(["end_call"]);
  });

  it("dispatches a CRM tool call with the trusted context and feeds the result back", async () => {
    const executeCrmTool = vi.fn(async () => ({ ok: true, data: { contacts: [{ id: "c1", name: "Dana" }] } }));
    const ctx = baseDeps({ executeCrmTool } as Partial<BridgeDeps>);
    ctx.rounds.push([
      { type: "tool_call", id: "tc1", name: "list_contacts", args: JSON.stringify({ q: "Dana" }) },
    ]);
    ctx.rounds.push([{ type: "text", text: "I found Dana." }, { type: "done" }]);

    await driveTurn(ctx, "who is Dana?");
    await vi.waitFor(() => expect(executeCrmTool).toHaveBeenCalled());

    expect(executeCrmTool).toHaveBeenCalledWith(
      {
        agentId: "a1",
        businessId: "b1",
        callId: "call-1",
        correlationId: expect.any(String),
        principal: { kind: "agent", id: "a1" },
      },
      { tool: "list_contacts", input: { q: "Dana" }, idempotencyKey: "tc1" },
    );

    await vi.waitFor(() => expect(ctx.chatCalls.length).toBe(2));
    const followUp = ctx.chatCalls[1].messages as { role: string; content: string }[];
    const toolMessage = followUp[followUp.length - 1];
    expect(toolMessage.content).toContain("list_contacts");
    expect(toolMessage.content).toContain("Dana");
    await vi.waitFor(() => expect(ctx.ttsSpeaks.some((s) => s === "I found Dana.")).toBe(true));
  });

  it("passes no idempotency key when the provider omitted the tool-call id", async () => {
    const executeCrmTool = vi.fn(async () => ({ ok: true, data: {} }));
    const ctx = baseDeps({ executeCrmTool } as Partial<BridgeDeps>);
    ctx.rounds.push([
      { type: "tool_call", id: "", name: "list_contacts", args: JSON.stringify({ q: "Dana" }) },
    ]);
    ctx.rounds.push([{ type: "text", text: "Done." }, { type: "done" }]);
    await driveTurn(ctx, "who is Dana?");
    await vi.waitFor(() => expect(executeCrmTool).toHaveBeenCalled());
    expect(executeCrmTool.mock.calls[0][1].idempotencyKey).toBeUndefined();
  });

  it("does not expose CRM tools when no executor is wired", async () => {
    const ctx = baseDeps();
    ctx.rounds.push([{ type: "text", text: "Hi." }, { type: "done" }]);
    await driveTurn(ctx);
    await vi.waitFor(() => expect(ctx.chatCalls.length).toBeGreaterThan(0));
    const names = (ctx.chatCalls[0].tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(names).toEqual(["end_call"]);
  });
});

describe("bridge setup guard", () => {
  it("treats an archived agent as unusable", () => {
    expect(bridgeAgentUsable({ status: "archived" })).toBe(false);
    expect(bridgeAgentUsable({ status: "draft" })).toBe(false);
    expect(bridgeAgentUsable({ status: "active" })).toBe(true);
    expect(bridgeAgentUsable(null)).toBe(false);
  });

  it("never loads a non-active agent for the cascade", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue({ id: "a1", status: "archived", businessId: "b1" });
    expect(await loadBridgeAgent("a1")).toBeNull();

    mockPrisma.agent.findUnique.mockResolvedValue({ id: "a1", status: "active", businessId: "b1" });
    expect(await loadBridgeAgent("a1")).toMatchObject({ id: "a1", businessId: "b1" });

    mockPrisma.agent.findUnique.mockResolvedValue(null);
    expect(await loadBridgeAgent("a1")).toBeNull();
  });
});