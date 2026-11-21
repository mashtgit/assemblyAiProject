import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    phoneNumber: { findFirst: vi.fn(), findUnique: vi.fn() },
    agent: { findFirst: vi.fn(), findUnique: vi.fn() },
    call: {
      count: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(),
      create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(),
    },
    twilioAccount: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

const originalSkip = process.env.TWILIO_SKIP_SIGNATURE;
const apps: FastifyInstance[] = [];

const baseConfig = {
  publicBaseUrl: "https://voice.example.com",
  nodeEnv: "test",
  voiceEngine: "byo",
  sessionSecret: "test-session-secret",
} as Config;

async function buildApp(config: Config = baseConfig): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(formbody);
  await app.register(websocket);
  await app.register(twilioMediaRoutes, { config });
  apps.push(app);
  return app;
}

beforeEach(() => {
  process.env.TWILIO_SKIP_SIGNATURE = "1";
  for (const model of Object.values(mockPrisma)) {
    for (const fn of Object.values(model)) fn.mockReset();
  }
  mockPrisma.phoneNumber.findFirst.mockResolvedValue({
    id: "pn1", userId: "u1", phoneNumber: "+15551234567",
    callerNameLookup: false, twilioAccountId: null,
  });
  mockPrisma.agent.findFirst.mockResolvedValue({
    id: "agent1", userId: "u1", status: "active", voiceEngine: "byo",
    assemblyAgentId: null, maxConcurrentCalls: 1, fallbackStrategy: "forward",
    reserveNumberId: null, callRecord: false, recordingConfigId: null,
  });
  mockPrisma.call.count.mockResolvedValue(0);
  mockPrisma.call.findFirst.mockResolvedValue(null);
  mockPrisma.call.create.mockResolvedValue({ id: "call1" });
});

afterEach(async () => {
  if (originalSkip === undefined) delete process.env.TWILIO_SKIP_SIGNATURE;
  else process.env.TWILIO_SKIP_SIGNATURE = originalSkip;
  while (apps.length) await apps.pop()?.close();
});

describe("Twilio voice routing for BYO agents", () => {
  it("routes an active BYO agent without an AssemblyAI deployment", async () => {
    const app = await buildApp();
    const response = await app.inject({
      method: "POST",
      url: "/twilio/voice",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "AccountSid=AC123&CallSid=CA123&From=%2B15557654321&To=%2B15551234567",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<Stream url="wss://voice.example.com/media-stream">');
    expect(response.body).toContain('<Parameter name="callId" value="call1"/>');
    expect(response.body).toContain('<Parameter name="agentId" value="agent1"/>');
    expect(response.body).toMatch(/<Parameter name="token" value="\d+\.[A-Za-z0-9_-]+"\/>/);
    expect(response.body).not.toContain("Agent not configured");
    expect(mockPrisma.agent.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: "active",
        OR: [{ voiceEngine: "byo" }, { assemblyAgentId: { not: null } }],
      }),
    }));
  });

  it("keeps the global legacy rollback strict", async () => {
    const app = await buildApp({ ...baseConfig, voiceEngine: "legacy" });
    const response = await app.inject({
      method: "POST",
      url: "/twilio/voice",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "AccountSid=AC123&CallSid=CA124&From=%2B15557654321&To=%2B15551234567",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Agent not configured");
    expect(mockPrisma.agent.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ assemblyAgentId: { not: null } }),
    }));
  });

  it("never honors TWILIO_SKIP_SIGNATURE in production", async () => {
    mockPrisma.twilioAccount.findFirst.mockResolvedValue(null);
    const app = await buildApp({ ...baseConfig, nodeEnv: "production" });
    const response = await app.inject({
      method: "POST",
      url: "/twilio/voice",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "AccountSid=AC123&CallSid=CA125&From=%2B15557654321&To=%2B15551234567",
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe("invalid_twilio_signature");
    expect(mockPrisma.phoneNumber.findFirst).not.toHaveBeenCalled();
  });
});
