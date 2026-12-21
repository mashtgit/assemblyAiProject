import formbody from "@fastify/formbody";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../src/config.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";

// Task 2: fake-prisma harness for the Twilio voice webhook busy-check.
const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    phoneNumber: { findFirst: vi.fn(), findUnique: vi.fn() },
    agent: { findFirst: vi.fn() },
    call: { count: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    twilioAccount: { findUnique: vi.fn() },
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

// The fix wraps count+create in a transaction that takes an advisory lock per agent.
let inTx = 0;
let txCount = 0;
mockPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
  inTx += 1;
  try { return await fn(mockPrisma); } finally { inTx -= 1; }
});
mockPrisma.$executeRaw.mockResolvedValue(1);

const originalSkip = process.env.TWILIO_SKIP_SIGNATURE;
const apps: FastifyInstance[] = [];

const baseConfig = {
  publicBaseUrl: "https://voice.example.com",
  nodeEnv: "test",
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

function voicePayload(callSid: string) {
  return `AccountSid=AC123&CallSid=${encodeURIComponent(callSid)}&From=%2B15557654321&To=%2B15551234567`;
}

async function postVoice(app: FastifyInstance, callSid: string) {
  return app.inject({
    method: "POST",
    url: "/twilio/voice",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: voicePayload(callSid),
  });
}

function stubVoiceAgent(overrides: Record<string, unknown> = {}) {
  mockPrisma.phoneNumber.findFirst.mockResolvedValue({
    id: "pn1", userId: "u1", phoneNumber: "+15551234567",
    callerNameLookup: false, twilioAccountId: null,
  });
  mockPrisma.agent.findFirst.mockResolvedValue({
    id: "agent1", userId: "u1", status: "active",
    maxConcurrentCalls: 1, fallbackStrategy: "forward",
    reserveNumberId: null, callRecord: false, recordingConfigId: null,
    businessId: null,
    ...overrides,
  });
  mockPrisma.call.findFirst.mockResolvedValue(null);
  // Simulated serialization inside a transaction: the first count reader sees 0,
  // the second sees 1 (the write the first one committed). Outside a transaction
  // both readers observe 0 (the bug this test guards against).
  mockPrisma.call.count.mockImplementation(async () => {
    if (inTx > 0) return txCount++;
    return 0;
  });
  mockPrisma.call.create.mockImplementation(async () => ({ id: "call-new" }));
}

beforeEach(() => {
  process.env.TWILIO_SKIP_SIGNATURE = "1";
  inTx = 0;
  txCount = 0;
  mockPrisma.$transaction.mockClear();
  mockPrisma.$executeRaw.mockClear();
  for (const model of Object.values(mockPrisma)) {
    if (typeof model !== "object") continue; // $transaction/$executeRaw are fns on the root mock
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
  stubVoiceAgent();
});

afterEach(async () => {
  if (originalSkip === undefined) delete process.env.TWILIO_SKIP_SIGNATURE;
  else process.env.TWILIO_SKIP_SIGNATURE = originalSkip;
  while (apps.length) await apps.pop()?.close();
});

describe("webhookLogFields", () => {
  it("returns last-4 versions of from/to and never full numbers", async () => {
    const { webhookLogFields } = await import("../src/routes/twilioWebhooks.routes.js");
    const result = webhookLogFields("CA1", "+15551234567", "+15557654321");
    expect(result.callSid).toBe("CA1");
    expect(result.fromLast4).toBe("4567");
    expect(result.toLast4).toBe("4321");
    expect(JSON.stringify(result)).not.toContain("+15551234567");
    expect(JSON.stringify(result)).not.toContain("+15557654321");
  });
});

describe("signature validation rejects missing AccountSid", () => {
  let savedSkip: string | undefined;
  beforeEach(() => {
    // Save whatever the global beforeEach set
    savedSkip = process.env.TWILIO_SKIP_SIGNATURE;
    // Need to delete this so rejectIfForgedTwilioForm actually checks signatures
    delete process.env.TWILIO_SKIP_SIGNATURE;
  });
  afterEach(() => {
    // Restore what was there (the global beforeEach will then restore originalSkip)
    if (savedSkip === undefined) delete process.env.TWILIO_SKIP_SIGNATURE;
    else process.env.TWILIO_SKIP_SIGNATURE = savedSkip;
  });
  it("POST without AccountSid → 403 invalid_twilio_signature", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/twilio/voice",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "CallSid=CA1&From=%2B15557654321&To=%2B15551234567", // no AccountSid
      // valid signature for the params with a fake token - but accountSid is empty so we reject
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "invalid_twilio_signature" });
  });
});

describe("twilio webhook routes are POST-only", () => {
  const getPaths = [
    "/twilio/voice",
    "/twilio/voice/",
    "/twilio/status",
    "/twilio/recording-callback",
    "/twilio/recording-callback/",
    "/twilio/transcript",
    "/twilio/transcript/",
  ];

  for (const url of getPaths) {
    it(`GET ${url} -> 404`, async () => {
      const app = await buildApp();
      apps.push(app);
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
    });
  }

  it("keeps canonical POST webhooks + media-stream WS", async () => {
    const app = await buildApp();
    apps.push(app);
    for (const url of [
      "/twilio/voice",
      "/twilio/status",
      "/twilio/recording-callback",
      "/twilio/transcript",
    ]) {
      expect(app.hasRoute({ method: "POST", url })).toBe(true);
    }
    expect(app.hasRoute({ method: "GET", url: "/media-stream" })).toBe(true);
  });
});

describe("POST /twilio/voice busy-check", () => {
  it("creates a call and returns a media stream when the agent is not busy", async () => {
    mockPrisma.call.count.mockResolvedValue(0);
    const app = await buildApp();
    const res = await postVoice(app, "CA-1");
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<Stream url="wss://voice.example.com/media-stream">');
    expect(mockPrisma.call.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("returns a busy response when in-progress calls reach maxConcurrentCalls", async () => {
    mockPrisma.call.count.mockResolvedValue(1);
    const app = await buildApp();
    const res = await postVoice(app, "CA-2");
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("<Say>All agents are busy, please try again later.</Say>");
    expect(mockPrisma.call.create).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("forwards to the reserve number when busy and forward fallback is configured", async () => {
    mockPrisma.agent.findFirst.mockResolvedValue({
      id: "agent1", userId: "u1", status: "active", maxConcurrentCalls: 1,
      fallbackStrategy: "forward", reserveNumberId: "reserve-1", callRecord: false,
      recordingConfigId: null, businessId: null,
    });
    mockPrisma.phoneNumber.findUnique.mockResolvedValue({
      id: "reserve-1", phoneNumber: "+15559998888",
    });
    mockPrisma.call.count.mockResolvedValue(1);
    const app = await buildApp();
    const res = await postVoice(app, "CA-3");
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("<Dial>+15559998888</Dial>");
    expect(mockPrisma.call.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "busy-forwarded" }) }),
    );
  });

  it("serializes concurrent calls: exactly one create, the other gets busy", async () => {
    const app = await buildApp();
    const [resA, resB] = await Promise.all([postVoice(app, "CA-10"), postVoice(app, "CA-11")]);
    expect(resA.statusCode).toBe(200);
    expect(resB.statusCode).toBe(200);
    expect(mockPrisma.call.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
    expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(2);
    const bodies = [resA.body, resB.body];
    expect(bodies).toEqual(expect.arrayContaining([
      expect.stringContaining('<Stream url="wss://voice.example.com/media-stream">'),
      expect.stringContaining("<Say>All agents are busy, please try again later.</Say>"),
    ]));
  });
});
