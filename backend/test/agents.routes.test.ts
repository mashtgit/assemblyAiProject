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
  const phoneNumber = {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  };
  return { mockPrisma: { agent, gatewayLlmModel, phoneNumber } };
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

describe("POST /api/agents/:id/publish never calls a live voice catalog", () => {
  const agentRow = {
    id: "a1", userId: "u1", assemblyAgentId: null, name: "op1", systemPrompt: "p",
    greeting: "g", voice: "alba", llmMode: "managed", llmGatewayModelId: null,
    externalLlmModel: null, defaultNumberId: null, reserveNumberId: null,
    maxConcurrentCalls: 1, fallbackStrategy: "forward", callRecord: false,
    callTranscript: false, maxDurationSeconds: 180,
  };

  it("publishes with two AAI calls (create + verify) and no GET /v1/voices", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue(agentRow);
    mockPrisma.agent.update.mockImplementation(async ({ data }: never) => ({ ...agentRow, ...(data as object) }));
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "aa9" }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "aa9" }), { status: 200 })) as unknown as typeof fetch;

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST", url: "/api/agents/a1/publish",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().assemblyAgentId).toBe("aa9");
    const urls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("/v1/voices"))).toBe(false);
  });
});

describe("direction + clientNumber validation (Stage D)", () => {
  const base = { name: "A", systemPrompt: "p", greeting: "g", voice: "alba" };

  async function post(payload: Record<string, unknown>) {
    const app = await buildApp();
    apps.push(app);
    return app.inject({ method: "POST", url: "/api/agents", headers: { cookie: `session=${token}` }, payload });
  }

  it("POST: no direction → stored as inbound with null clientNumber", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ direction: "inbound", clientNumber: null }),
    }));
  });

  it("POST: outbound accepted", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, direction: "outbound" });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ direction: "outbound" }),
    }));
  });

  it("POST: invalid direction → 400, nothing created", async () => {
    const res = await post({ ...base, direction: "sideways" });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("POST: clientNumber normalized to E.164; blank → null", async () => {
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });
    const res = await post({ ...base, clientNumber: " +1 (414) 338-6255 " });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ clientNumber: "+14143386255" }),
    }));
    await post({ ...base, clientNumber: "" });
    expect(mockPrisma.agent.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ clientNumber: null }),
    }));
  });

  it("POST: invalid clientNumber → 400", async () => {
    const res = await post({ ...base, clientNumber: "12345" });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.create).not.toHaveBeenCalled();
  });

  it("PUT: direction + clientNumber flow through optional updates", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", assemblyAgentId: null, llmMode: "managed", callRecord: false, callTranscript: false });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1", name: "n1" });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` },
      payload: { direction: "outbound", clientNumber: "+14143386255" },
    });
    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ direction: "outbound", clientNumber: "+14143386255" }),
    }));
  });

  it("PUT: invalid direction → 400, not saved", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({ id: "a1", assemblyAgentId: null, llmMode: "managed", callRecord: false, callTranscript: false });
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { direction: "nope" },
    });
    expect(res.statusCode).toBe(400);
    expect(mockPrisma.agent.update).not.toHaveBeenCalled();
  });
});

describe("number sources (ClientTwilioNumber / ClientRealNumber)", () => {
  const base = { name: "A", systemPrompt: "p", greeting: "g", voice: "alba" };

  async function post(payload: Record<string, unknown>) {
    const app = await buildApp();
    apps.push(app);
    return app.inject({ method: "POST", url: "/api/agents", headers: { cookie: `session=${token}` }, payload });
  }

  it("POST: defaultNumber creates a draft ClientTwilioNumber row", async () => {
    mockPrisma.phoneNumber.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "pn-new", userId: "u1" });
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-new" });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });

    const res = await post({ ...base, defaultNumber: "+14143386255" });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ phoneNumber: "+14143386255", source: "ClientTwilioNumber", status: "pending" }),
    }));
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ defaultNumberId: "pn-new" }),
    }));
  });

  it("POST: existing number is reused without creating a row", async () => {
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({
      id: "pn1", userId: "u1", phoneNumber: "+14143386255",
      source: "ClientTwilioNumber", twilioSid: null, saasNumberId: null,
    });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });

    const res = await post({ ...base, defaultNumber: "+14143386255" });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.create).not.toHaveBeenCalled();
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ defaultNumberId: "pn1" }),
    }));
  });

  it("POST: Main creates a ClientRealNumber row for the real number", async () => {
    mockPrisma.phoneNumber.findFirst.mockResolvedValue(null);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-real" });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });

    const res = await post({ ...base, clientNumber: "+14143386255" });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ phoneNumber: "+14143386255", source: "ClientRealNumber" }),
    }));
  });

  it("POST: Main does not touch the pool number source", async () => {
    mockPrisma.phoneNumber.findFirst
      .mockResolvedValueOnce({ id: "pn_pool", userId: "u1", phoneNumber: "+15550000000", source: "callmax", twilioSid: "PNpool", saasNumberId: "sn1" })
      .mockResolvedValueOnce(null);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-real" });
    mockPrisma.agent.create.mockResolvedValue({ id: "a2" });

    const res = await post({ ...base, clientNumber: "+14143386255", defaultNumber: null, defaultNumberId: "pn_pool" });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.agent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ defaultNumberId: "pn_pool" }),
    }));
  });

  it("PUT: defaultNumber marks the linked row ClientTwilioNumber", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", assemblyAgentId: null, llmMode: "managed",
      callRecord: false, callTranscript: false, defaultNumberId: null, clientNumber: null,
    });
    mockPrisma.phoneNumber.findFirst.mockResolvedValue({
      id: "pn1", userId: "u1", phoneNumber: "+14143386255",
      source: "ClientTwilioNumber", twilioSid: null, saasNumberId: null,
    });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { defaultNumber: "+14143386255" },
    });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "pn1", userId: "u1" }),
      data: { source: "ClientTwilioNumber" },
    }));
  });

  it("PUT: Main creates a ClientRealNumber row for the real number", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", assemblyAgentId: null, llmMode: "managed",
      callRecord: false, callTranscript: false, defaultNumberId: "pn_pool", clientNumber: null,
    });
    mockPrisma.phoneNumber.findFirst.mockResolvedValue(null);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-real" });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` }, payload: { clientNumber: "+14143386255" },
    });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.phoneNumber.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ phoneNumber: "+14143386255", source: "ClientRealNumber" }),
    }));
  });

  it("PUT: Main keeps the pool number when defaultNumber is null", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "a1", assemblyAgentId: null, llmMode: "managed",
      callRecord: false, callTranscript: false, defaultNumberId: "pn_pool", clientNumber: null,
    });
    mockPrisma.phoneNumber.findFirst
      .mockResolvedValueOnce({ id: "pn_pool", userId: "u1" })
      .mockResolvedValueOnce(null);
    mockPrisma.phoneNumber.create.mockResolvedValue({ id: "pn-real" });
    mockPrisma.agent.update.mockResolvedValue({ id: "a1" });

    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "PUT", url: "/api/agents/a1",
      headers: { cookie: `session=${token}` },
      payload: { clientNumber: "+14143386255", defaultNumber: null, defaultNumberId: "pn_pool" },
    });

    expect(res.statusCode).toBe(200);
    expect(mockPrisma.agent.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ defaultNumberId: "pn_pool" }),
    }));
  });
});
