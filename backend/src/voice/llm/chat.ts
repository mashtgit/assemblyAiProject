import { isAaiGateway, type LlmEntry } from "./verify.js";
import { assertPublicHttpsUrl } from "../../utils/publicUrl.js";

export type ChatRole = "system" | "user" | "assistant";
export type ChatMessage = { role: ChatRole; content: string };
export type LlmEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; args: string }
  | { type: "done" };

export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly retryAfter: string | null = null,
  ) {
    super(`LLM ${status}: ${body.slice(0, 300)}`);
  }
}

type StreamOpts = {
  llm: LlmEntry;
  messages: ChatMessage[];
  tools?: unknown[];
  signal: AbortSignal;
  maxTokens?: number;
  publicUrlCheck?: (url: string) => Promise<void>;
  fallbacks?: string[]; // Gateway fallback model ids, in priority order
  circuitBreaker?: boolean; // only meaningful together with fallbacks
};

// Streams an OpenAI-compatible chat completion from the AssemblyAI Gateway
// (raw key auth) or a tenant's custom provider (Bearer auth).
export async function* streamChat(opts: StreamOpts): AsyncGenerator<LlmEvent> {
  const { llm, messages, tools, signal, maxTokens = 400 } = opts;
  const gateway = isAaiGateway(llm.base_url);
  if (!gateway) await (opts.publicUrlCheck ?? assertPublicHttpsUrl)(llm.base_url);
  const body: Record<string, unknown> = {
    model: llm.model,
    messages,
    stream: true,
    max_tokens: maxTokens,
  };
  // Gemini-class Gateway models burn max_tokens on reasoning unless pinned.
  if (gateway) body.reasoning_effort = "minimal";
  // Fallbacks are a Gateway-only feature; never leak them to a custom provider.
  if (gateway && opts.fallbacks?.length) {
    body.fallbacks = opts.fallbacks.map((model) => ({ model }));
    // Gateway defaults depth to 1; without the count the second fallback is never tried.
    const fallbackConfig: Record<string, unknown> = { depth: opts.fallbacks.length };
    if (opts.circuitBreaker) {
      fallbackConfig.circuit_breaker_config = { percent_threshold: 200, failure_threshold: 20 };
    }
    body.fallback_config = fallbackConfig;
  }
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  const res = await fetch(`${llm.base_url.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: gateway ? llm.api_key : `Bearer ${llm.api_key}`,
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal,
  });
  if (!res.ok || !res.body) {
    const txt = await res.text().catch(() => "");
    throw new LlmHttpError(res.status, txt, res.headers.get("retry-after"));
  }

  const calls = new Map<number, { id: string; name: string; args: string }>();
  const decoder = new TextDecoder();
  let buf = "";
  let done = false;

  // Process a single SSE block (terminated by a blank line) into events.
  // Returns the text/tool events to yield; tool calls are accumulated in
  // `calls` and yielded after the stream ends.
  const processBlock = (block: string): LlmEvent[] => {
    const events: LlmEvent[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") {
        done = true;
        break;
      }
      let parsed: { choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[] };
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const delta = parsed.choices?.[0]?.delta;
      if (delta?.content) events.push({ type: "text", text: delta.content });
      for (const tc of delta?.tool_calls ?? []) {
        const index = tc.index ?? 0;
        const acc = calls.get(index) ?? { id: "", name: "", args: "" };
        if (tc.id) acc.id = tc.id;
        if (tc.function?.name) acc.name += tc.function.name;
        if (tc.function?.arguments) acc.args += tc.function.arguments;
        calls.set(index, acc);
      }
    }
    return events;
  };

  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let separator = /\r?\n\r?\n/.exec(buf);
    while (separator?.index !== undefined) {
      const block = buf.slice(0, separator.index);
      buf = buf.slice(separator.index + separator[0].length);
      for (const event of processBlock(block)) yield event;
      if (done) break;
      separator = /\r?\n\r?\n/.exec(buf);
    }
    if (done) break;
  }

  // Flush any trailing event that was not terminated by a blank line.
  if (buf.trim() && !done) {
    for (const event of processBlock(buf)) yield event;
    buf = "";
  }

  for (const call of calls.values()) {
    // Never fall back to the tool NAME as the id: the bridge forwards it as
    // the idempotency key, and a name-scoped key would block the agent's
    // second mutation of the same tool forever (hash mismatch).
    if (call.name) yield { type: "tool_call", id: call.id || "", name: call.name, args: call.args || "{}" };
  }
  yield { type: "done" };
}
