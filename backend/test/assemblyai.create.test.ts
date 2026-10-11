import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssemblyAgent } from "../src/assemblyai/client.js";

const cfg = { assemblyAiApiKey: "test-key", aaiEndpointHost: "agents.assemblyai.com" } as never;
const params = {
  name: "probe",
  systemPrompt: "prompt",
  greeting: "hi",
  voice: "anna",
  llm: [],
} as never;

describe("createAssemblyAgent verify-after-create", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("returns the id when the created agent is immediately readable", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "agent_new123" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "agent_new123" }), { status: 200 })) as unknown as typeof fetch;
    const out = await createAssemblyAgent(cfg, params);
    expect(out.id).toBe("agent_new123");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("throws loudly when the created id is not readable (ghost create)", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "agent_ghost" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ code: "agent_not_found", message: "Agent not found" }),
        { status: 404 },
      )) as unknown as typeof fetch;
    await expect(createAssemblyAgent(cfg, params)).rejects.toThrow(/not readable/);
  });

  it("logs via the injected logger instead of console", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "agent_new123" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "agent_new123" }), { status: 200 })) as unknown as typeof fetch;
    const lines: string[] = [];
    const log = {
      info: (...a: unknown[]) => { lines.push(a.join(" ")); },
      warn: (...a: unknown[]) => { lines.push(a.join(" ")); },
      error: (...a: unknown[]) => { lines.push(a.join(" ")); },
    } as never;
    await createAssemblyAgent(cfg, params, { log });
    expect(lines.join("\n")).toContain("agent_new123");
  });
});
