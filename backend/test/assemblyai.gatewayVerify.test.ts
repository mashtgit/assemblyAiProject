import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssemblyAgent, verifyGatewayLlmAccess } from "../src/assemblyai/client.js";

const gwLlm = [{ base_url: "https://llm-gateway.assemblyai.com/v1", model: "gpt-5-mini", api_key: "test-key" }] as never;

describe("verifyGatewayLlmAccess", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("passes when the gateway accepts the model", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [] }), { status: 200 })) as unknown as typeof fetch;
    await expect(verifyGatewayLlmAccess(gwLlm)).resolves.toBeUndefined();
    const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://llm-gateway.assemblyai.com/v1/chat/completions");
    expect(JSON.parse(String(init.body)).model).toBe("gpt-5-mini");
  });

  it("throws an actionable error when the account has no access", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ message: "invalid request body", metadata: { errors: ["Your account does not have access to this LLM Gateway model"] } }),
        { status: 400 },
      )) as unknown as typeof fetch;
    await expect(verifyGatewayLlmAccess(gwLlm)).rejects.toThrow(/no usable access.*gpt-5-mini/);
  });

  it("createAssemblyAgent fails fast before POST /v1/agents on gateway denial", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("denied", { status: 403 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const cfg = { assemblyAiApiKey: "test-key", aaiEndpointHost: "agents.us.assemblyai.com" } as never;
    await expect(createAssemblyAgent(cfg, {
      name: "probe", systemPrompt: "p", greeting: "hi", voice: "anna", llm: gwLlm,
    } as never)).rejects.toThrow(/no usable access/);
    // probe only — the agent create must never fire
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("createAssemblyAgent skips the probe when llm is empty (managed)", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "a1" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "a1" }), { status: 200 })) as unknown as typeof fetch;
    const cfg = { assemblyAiApiKey: "test-key", aaiEndpointHost: "agents.us.assemblyai.com" } as never;
    const out = await createAssemblyAgent(cfg, {
      name: "probe", systemPrompt: "p", greeting: "hi", voice: "anna", llm: [],
    } as never);
    expect(out.id).toBe("a1");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
});
