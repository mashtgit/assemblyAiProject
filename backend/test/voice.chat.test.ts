import { afterEach, describe, expect, it, vi } from "vitest";
import { LlmHttpError, streamChat, type LlmEvent } from "../src/voice/llm/chat.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function streamBody(parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
}

async function collect(stream: AsyncGenerator<LlmEvent>): Promise<LlmEvent[]> {
  const events: LlmEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const gateway = {
  base_url: "https://llm-gateway.assemblyai.com/v1",
  model: "gemini-3.6-flash",
  api_key: "gateway-key",
};

describe("streamChat", () => {
  it("parses chunked CRLF SSE text and an accumulated tool call", async () => {
    let request: { url: string; init: RequestInit } | null = null;
    const sse = [
      'data: {"choices":[{"delta":{"content":"Hello "}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"there","tool_calls":[{"index":0,"id":"tc1","function":{"name":"end_","arguments":"{\\"mes"}}]}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"call","arguments":"sage\\":\\"Bye\\"}"}}]}}]}\r\n\r\n',
      "data: [DONE]\r\n\r\n",
    ].join("");
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      request = { url: String(url), init: init ?? {} };
      // Deliberately split across JSON and SSE boundaries.
      return new Response(streamBody([sse.slice(0, 37), sse.slice(37, 113), sse.slice(113)]));
    }) as unknown as typeof fetch;

    const events = await collect(streamChat({
      llm: gateway,
      messages: [{ role: "user", content: "hello" }],
      tools: [{ type: "function" }],
      signal: new AbortController().signal,
    }));

    expect(events).toEqual([
      { type: "text", text: "Hello " },
      { type: "text", text: "there" },
      { type: "tool_call", id: "tc1", name: "end_call", args: '{"message":"Bye"}' },
      { type: "done" },
    ]);
    expect(request?.url).toBe("https://llm-gateway.assemblyai.com/v1/chat/completions");
    expect((request?.init.headers as Record<string, string>).authorization).toBe("gateway-key");
    const body = JSON.parse(String(request?.init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: "gemini-3.6-flash",
      stream: true,
      max_tokens: 400,
      reasoning_effort: "minimal",
      tool_choice: "auto",
    });
  });

  it("yields an empty id (never the tool name) when the provider omits tool-call ids", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"create_contact","arguments":"{}"}}]}}]}\r\n\r\n',
      "data: [DONE]\r\n\r\n",
    ].join("");
    globalThis.fetch = vi.fn(async () => new Response(streamBody([sse]))) as unknown as typeof fetch;
    const events = await collect(streamChat({
      llm: gateway,
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function" }],
      signal: new AbortController().signal,
    }));
    expect(events).toContainEqual({ type: "tool_call", id: "", name: "create_contact", args: "{}" });
  });

  it("uses Bearer auth for a custom OpenAI-compatible provider", async () => {
    let authorization = "";
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      authorization = (init?.headers as Record<string, string>).authorization;
      return new Response(streamBody(["data: [DONE]\n\n"]));
    }) as unknown as typeof fetch;

    await collect(streamChat({
      llm: { base_url: "https://openrouter.ai/api/v1", model: "m", api_key: "custom-key" },
      messages: [{ role: "user", content: "hello" }],
      signal: new AbortController().signal,
      publicUrlCheck: async () => {},
    }));

    expect(authorization).toBe("Bearer custom-key");
  });

  it("blocks a custom provider when its URL fails the public-host check", async () => {
    const check = vi.fn(async () => { throw new Error("baseUrl must resolve only to a public host"); });
    globalThis.fetch = vi.fn() as unknown as typeof fetch;

    await expect(collect(streamChat({
      llm: { base_url: "https://internal.example/v1", model: "m", api_key: "key" },
      messages: [{ role: "user", content: "hello" }],
      signal: new AbortController().signal,
      publicUrlCheck: check,
    }))).rejects.toThrow("public host");
    expect(check).toHaveBeenCalledWith("https://internal.example/v1");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("surfaces status, truncated body, and Retry-After on HTTP errors", async () => {
    globalThis.fetch = vi.fn(async () => new Response("x".repeat(500), {
      status: 429,
      headers: { "retry-after": "7" },
    })) as unknown as typeof fetch;

    let error: (LlmHttpError & { retryAfter?: string | null }) | null = null;
    try {
      await collect(streamChat({
        llm: gateway,
        messages: [{ role: "user", content: "hello" }],
        signal: new AbortController().signal,
      }));
    } catch (caught) {
      error = caught as LlmHttpError & { retryAfter?: string | null };
    }

    expect(error).toBeInstanceOf(LlmHttpError);
    expect(error?.status).toBe(429);
    expect(error?.body).toHaveLength(500);
    expect(error?.message).toContain("x".repeat(300));
    expect(error?.message).not.toContain("x".repeat(301));
    expect(error?.retryAfter).toBe("7");
  });

  it("propagates AbortSignal cancellation", async () => {
    const controller = new AbortController();
    globalThis.fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      })) as unknown as typeof fetch;

    const pending = collect(streamChat({
      llm: gateway,
      messages: [{ role: "user", content: "hello" }],
      signal: controller.signal,
    }));
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("sends fallbacks with a depth equal to their count, without circuit config when disabled", async () => {
    let body: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(streamBody(["data: [DONE]\n\n"]));
    }) as unknown as typeof fetch;

    await collect(streamChat({
      llm: gateway,
      messages: [{ role: "user", content: "hello" }],
      signal: new AbortController().signal,
      fallbacks: ["gpt-5-mini", "claude-sonnet-4-6"],
    }));

    expect(body?.fallbacks).toEqual([{ model: "gpt-5-mini" }, { model: "claude-sonnet-4-6" }]);
    // Gateway defaults depth to 1 — without the count the second fallback is unreachable.
    expect(body?.fallback_config).toEqual({ depth: 2 });
  });

  it("sends depth plus circuit_breaker_config only when fallbacks are enabled", async () => {
    let body: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(streamBody(["data: [DONE]\n\n"]));
    }) as unknown as typeof fetch;

    await collect(streamChat({
      llm: gateway,
      messages: [{ role: "user", content: "hello" }],
      signal: new AbortController().signal,
      fallbacks: ["gpt-5-mini"],
      circuitBreaker: true,
    }));
    expect(body?.fallback_config).toEqual({
      depth: 1,
      circuit_breaker_config: { percent_threshold: 200, failure_threshold: 20 },
    });

    await collect(streamChat({
      llm: gateway,
      messages: [{ role: "user", content: "hello" }],
      signal: new AbortController().signal,
      circuitBreaker: true,
    }));
    expect(body?.fallback_config).toBeUndefined();
    expect(body?.fallbacks).toBeUndefined();
  });

  it("never sends fallbacks to a custom provider", async () => {
    let body: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(streamBody(["data: [DONE]\n\n"]));
    }) as unknown as typeof fetch;

    await collect(streamChat({
      llm: { base_url: "https://openrouter.ai/api/v1", model: "m", api_key: "custom-key" },
      messages: [{ role: "user", content: "hello" }],
      signal: new AbortController().signal,
      publicUrlCheck: async () => {},
      fallbacks: ["gpt-5-mini"],
      circuitBreaker: true,
    }));

    expect(body?.fallbacks).toBeUndefined();
    expect(body?.fallback_config).toBeUndefined();
  });

  it("flushes a trailing SSE event without a blank-line terminator", async () => {
    const sse = 'data: {"choices":[{"delta":{"content":"hi","tool_calls":[{"index":0,"id":"c1","function":{"name":"t","arguments":"{}"}}]}}]}\n';
    globalThis.fetch = vi.fn(async () => new Response(streamBody([sse]))) as unknown as typeof fetch;
    const events = await collect(streamChat({
      llm: gateway,
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function" }],
      signal: new AbortController().signal,
    }));
    expect(events).toEqual([
      { type: "text", text: "hi" },
      { type: "tool_call", id: "c1", name: "t", args: "{}" },
      { type: "done" },
    ]);
  });
});
