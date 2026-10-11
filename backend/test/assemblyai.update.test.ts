import { afterEach, describe, expect, it, vi } from "vitest";
import { updateAssemblyAgent } from "../src/assemblyai/client.js";

const cfg = { assemblyAiApiKey: "test-key", aaiEndpointHost: "agents.assemblyai.com" } as never;

describe("updateAssemblyAgent", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("returns the updated agent json", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "aa1", voice: { voice_id: "jane" } }), { status: 200 })) as unknown as typeof fetch;
    const out = await updateAssemblyAgent(cfg, "aa1", { voice: "jane" } as never) as { id: string };
    expect(out.id).toBe("aa1");
  });

  it("logs via the injected logger instead of console", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "aa1" }), { status: 200 })) as unknown as typeof fetch;
    const lines: string[] = [];
    const log = {
      info: (...a: unknown[]) => { lines.push(a.join(" ")); },
      warn: (...a: unknown[]) => { lines.push(a.join(" ")); },
      error: (...a: unknown[]) => { lines.push(a.join(" ")); },
    } as never;
    await updateAssemblyAgent(cfg, "aa1", { voice: "jane" } as never, { log });
    expect(lines.join("\n")).toContain("aa1");
  });
});
