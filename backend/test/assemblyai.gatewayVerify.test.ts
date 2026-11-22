import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssemblyAgent, verifyGatewayLlmAccess } from "../src/assemblyai/client.js";

const gwLlm = [{ base_url: "https://llm-gateway.assemblyai.com/v1", model: "gpt-5-mini", api_key: "test-key" }] as never;

describe("verifyGatewayLlmAccess", () => {
  const originalFetch = globalThis.fetch;
  const allowPublicUrl = async () => {};
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("passes when the gateway accepts the model", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [] }), { status: 200 })) as unknown as typeof fetch;
    await expect(verifyGatewayLlmAccess(gwLlm)).resolves.toBeUndefined();
    const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://llm-gateway.assemblyai.com/v1/chat/completions");
    expect(JSON.parse(String(init.body)).model).toBe("gpt-5-mini");
    // AAI convention: raw key, no Bearer prefix
    expect((init.headers as Record<string, string>).authorization).toBe("test-key");
  });

  it("sends Bearer auth for OpenAI-compatible custom providers", async () => {
    const custom = [{ base_url: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", api_key: "sk-or-test" }] as never;
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [] }), { status: 200 })) as unknown as typeof fetch;
    await expect(verifyGatewayLlmAccess(custom, allowPublicUrl)).resolves.toBeUndefined();
    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-or-test");
    // user-controlled URL: redirects must not be followed (SSRF)
    expect(init.redirect).toBe("error");
  });

  it("custom-provider denial is reported as a provider error, not an AssemblyAI account error", async () => {
    const custom = [{ base_url: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", api_key: "sk-or-test" }] as never;
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ error: { message: "Missing Authentication header", code: 401 } }),
        { status: 401 },
      )) as unknown as typeof fetch;
    let msg = "";
    try { await verifyGatewayLlmAccess(custom, allowPublicUrl); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/Custom LLM probe/);
    expect(msg).toContain("https://openrouter.ai/api/v1");
    expect(msg).not.toMatch(/AssemblyAI account|billing plan|Data Controls/);
  });

  it("custom-provider network failure is not reported as an LLM Gateway failure", async () => {
    const custom = [{ base_url: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini", api_key: "sk-or-test" }] as never;
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new Error("ENOTFOUND")) as unknown as typeof fetch;
    let msg = "";
    try { await verifyGatewayLlmAccess(custom, allowPublicUrl); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/Custom LLM probe .* failed to reach https:\/\/openrouter\.ai\/api\/v1/);
    expect(msg).not.toMatch(/LLM Gateway/);
  });

  it("blocks a custom provider before fetch when its host is not public", async () => {
    const custom = [{ base_url: "https://internal.example/v1", model: "m", api_key: "key" }] as never;
    const check = vi.fn(async () => { throw new Error("baseUrl must resolve only to a public host"); });
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    await expect(verifyGatewayLlmAccess(custom, check)).rejects.toThrow("public host");
    expect(check).toHaveBeenCalledWith("https://internal.example/v1");
    expect(globalThis.fetch).not.toHaveBeenCalled();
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

  it("probes every supplied model, not just the first", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const entries = [
      { base_url: "https://llm-gateway.assemblyai.com/v1", model: "primary", api_key: "k" },
      { base_url: "https://llm-gateway.assemblyai.com/v1", model: "fallback-a", api_key: "k" },
      { base_url: "https://llm-gateway.assemblyai.com/v1", model: "fallback-b", api_key: "k" },
    ] as never;

    await expect(verifyGatewayLlmAccess(entries)).resolves.toBeUndefined();
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
    const models = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => JSON.parse(String((c[1] as RequestInit).body)).model);
    expect(models).toEqual(["primary", "fallback-a", "fallback-b"]);
  });

  it("reports the specific fallback that is denied", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response("denied", { status: 400 })) as unknown as typeof fetch;
    const entries = [
      { base_url: "https://llm-gateway.assemblyai.com/v1", model: "primary", api_key: "k" },
      { base_url: "https://llm-gateway.assemblyai.com/v1", model: "fallback-a", api_key: "k" },
    ] as never;

    await expect(verifyGatewayLlmAccess(entries)).rejects.toThrow(/no usable access.*fallback-a/);
  });
});
