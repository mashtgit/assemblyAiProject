import { describe, expect, it, vi } from "vitest";
import { ensureRemoteAgent, remoteSyncNeeded } from "../src/assemblyai/client.js";

const notFound = () =>
  new Error('AssemblyAI update agent failed 404: {"code":"agent_not_found","message":"Agent not found"}');

const params = {
  name: "valentina",
  systemPrompt: "prompt",
  greeting: "hi",
  voice: "jane",
  llm: [],
} as never;

describe("ensureRemoteAgent", () => {
  it("creates when there is no assemblyAgentId", async () => {
    const create = vi.fn().mockResolvedValue({ id: "new-id", raw: {} });
    const update = vi.fn();
    const out = await ensureRemoteAgent({} as never, null, params, { update, create } as never);
    expect(out).toEqual({ id: "new-id", recreated: true });
    expect(update).not.toHaveBeenCalled();
  });

  it("updates in place when the remote agent exists", async () => {
    const get = vi.fn().mockResolvedValue({ id: "live-id" });
    const update = vi.fn().mockResolvedValue({});
    const create = vi.fn();
    const out = await ensureRemoteAgent({} as never, "live-id", params, { update, create, get } as never);
    expect(out).toEqual({ id: "live-id", recreated: false });
    expect(create).not.toHaveBeenCalled();
  });

  it("recreates without updating when GET says the agent is gone (PUT 2xx can't be trusted)", async () => {
    const get = vi.fn().mockRejectedValue(new Error("get agent 404"));
    const update = vi.fn();
    const create = vi.fn().mockResolvedValue({ id: "fresh-id", raw: {} });
    const out = await ensureRemoteAgent({} as never, "stale-id", params, { update, create, get } as never);
    expect(out).toEqual({ id: "fresh-id", recreated: true });
    expect(update).not.toHaveBeenCalled();
  });

  it("rethrows non-404 GET errors without updating or creating", async () => {
    const get = vi.fn().mockRejectedValue(new Error("get agent 502"));
    const update = vi.fn();
    const create = vi.fn();
    await expect(ensureRemoteAgent({} as never, "live-id", params, { update, create, get } as never)).rejects.toThrow("502");
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("rethrows non-404 update errors without creating", async () => {
    const get = vi.fn().mockResolvedValue({ id: "live-id" });
    const update = vi.fn().mockRejectedValue(new Error("AssemblyAI update agent failed 502: boom"));
    const create = vi.fn();
    await expect(ensureRemoteAgent({} as never, "live-id", params, { update, create, get } as never)).rejects.toThrow("502");
    expect(create).not.toHaveBeenCalled();
  });

  it("recreates when update 404s and the agent is really gone", async () => {
    const update = vi.fn().mockRejectedValue(notFound());
    const get = vi.fn().mockRejectedValue(new Error("get agent 404"));
    const create = vi.fn().mockResolvedValue({ id: "fresh-id", raw: {} });
    const out = await ensureRemoteAgent({} as never, "stale-id", params, { update, create, get } as never);
    expect(out).toEqual({ id: "fresh-id", recreated: true });
  });

  it("retries update once when 404 looks transient (GET finds the agent)", async () => {    const update = vi.fn().mockRejectedValueOnce(notFound()).mockResolvedValueOnce({});
    const get = vi.fn().mockResolvedValue({ id: "live-id" });
    const create = vi.fn();
    const out = await ensureRemoteAgent({} as never, "live-id", params, { update, create, get } as never);
    expect(out).toEqual({ id: "live-id", recreated: false });
    expect(update).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("remoteSyncNeeded", () => {
  it("is false when nothing changed", () => {
    expect(remoteSyncNeeded({})).toBe(false);
  });

  it("is true for a name-only change", () => {
    expect(remoteSyncNeeded({ name: "renamed" })).toBe(true);
  });

  it("is true even for local-only fields (sync is a cheap idempotent PUT)", () => {
    expect(remoteSyncNeeded({ maxDurationSeconds: 120 })).toBe(true);
  });
});
