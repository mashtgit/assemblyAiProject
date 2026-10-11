import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { agentsRoutes } from "../src/routes/agents.routes.js";

const SECRET = "test-secret";
const cfg = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  assemblyAiApiKey: "test-key",
  aaiEndpointHost: "agents.assemblyai.com",
} as unknown as Config;

const { mockPrisma } = vi.hoisted(() => {
  const agent = {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };
  const gatewayLlmModel = { findUnique: vi.fn() };
  return { mockPrisma: { agent, gatewayLlmModel } };
});
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(agentsRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
const originalFetch = globalThis.fetch;
const token = signSession({ userId: "u1" }, SECRET, 3600);

beforeEach(() => {
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  while (apps.length) await apps.pop()?.close();
});

function stubEnsureOk(remoteId: string) {
  globalThis.fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: remoteId }), { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 })) as unknown as typeof fetch;
}

describe("PUT /api/agents/:id returns fresh state", () => {
  it("returns the post-patch row (publishedConfig), not the stale pre-patch row", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", assemblyAgentId: "aa1", llmMode: "managed", callRecord: false, callTranscript: false,
    });
    mockPrisma.agent.update
      .mockResolvedValueOnce({ id: "a1", name: "n1" })
      .mockResolvedValueOnce({ id: "a1", name: "n1", publishedConfig: {} });
    mockPrisma.agent.findUnique
      .mockResolvedValueOnce({
        id: "a1", name: "n1", llmMode: "managed", voice: "alba", systemPrompt: "p",
        greeting: "g", externalLlmModel: null, defaultNumber: null, reserveNumber: null,
        maxConcurrentCalls: 1, fallbackStrategy: "forward", callRecord: false,
        callTranscript: false, maxDurationSeconds: 180,
      })
      .mockResolvedValueOnce({
        id: "a1", name: "n1",
        publishedConfig: { assemblyAgentId: "aa1" },
        publishedAt: "2026-10-11T00:00:00.000Z",
      });
    stubEnsureOk("aa1");

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { name: "n1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().agent.publishedConfig).toMatchObject({ assemblyAgentId: "aa1" });
  });
});

describe("DELETE /api/agents/:id guards remote orphans", () => {
  it("409s when the agent has a remote id and deleteRemote is not set (no local delete)", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", assemblyAgentId: "aa1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "DELETE", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("remote_delete_required");
    expect(mockPrisma.agent.delete).not.toHaveBeenCalled();
  });

  it("deletes locally when there is no remote agent", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", assemblyAgentId: null });
    mockPrisma.agent.delete.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "DELETE", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true });
  });
});

describe("POST /api/agents/:id/publish checks the live voice catalog without blocking", () => {
  const agentRow = {
    id: "a1", userId: "u1", assemblyAgentId: null, name: "op1", systemPrompt: "p",
    greeting: "g", voice: "alba", llmMode: "managed", llmGatewayModelId: null,
    externalLlmModel: null, defaultNumberId: null, reserveNumberId: null,
    maxConcurrentCalls: 1, fallbackStrategy: "forward", callRecord: false,
    callTranscript: false, maxDurationSeconds: 180,
  };

  function stubPublish(voicesRes: Response) {
    mockPrisma.agent.findUnique.mockResolvedValue(agentRow);
    mockPrisma.agent.update.mockImplementation(async ({ data }: never) => ({ ...agentRow, ...(data as object) }));
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(voicesRes)
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "aa9" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "aa9" }), { status: 200 })) as unknown as typeof fetch;
  }

  it("publishes even when the voice is missing from the live catalog", async () => {
    stubPublish(new Response(JSON.stringify({ voices: [{ voice_id: "anna" }] }), { status: 200 }));

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().assemblyAgentId).toBe("aa9");
  });

  it("publishes even when the voice catalog is unreachable", async () => {
    stubPublish(new Response("upstream down", { status: 500 }));

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().assemblyAgentId).toBe("aa9");
  });
});
