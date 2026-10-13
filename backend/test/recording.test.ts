import cookie from "@fastify/cookie";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";
import { deleteTwilioRecording, fetchRecordingMedia, mapRecordingProxyError } from "../src/twilio/client.js";

const SECRET = "test-secret";
const cfg = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
} as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    call: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    phoneNumber: { findUnique: vi.fn() },
    twilioAccount: { findUnique: vi.fn(), findFirst: vi.fn() },
    agent: { findUnique: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

const SID = "AC" + "a".repeat(32);
const TOKEN = "0".repeat(32);
const RE = "RE" + "c".repeat(32);

function resp(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(body as BodyInit, { status, headers });
}

describe("fetchRecordingMedia", () => {
  const orig = globalThis.fetch;
  afterEach(() => { globalThis.fetch = orig; vi.restoreAllMocks(); });

  it("GETs .mp3 with Basic auth and returns bytes + content-type", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const mock = vi.fn().mockResolvedValue(resp(bytes, 200, { "content-type": "audio/mpeg" }));
    globalThis.fetch = mock as unknown as typeof fetch;
    const out = await fetchRecordingMedia({ twilioApiBase: "https://api.twilio.com" } as never, SID, TOKEN, RE);
    expect(String(mock.mock.calls[0][0])).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Recordings/${RE}.mp3`);
    expect(out.contentType).toContain("audio/mpeg");
    expect(out.bytes.byteLength).toBe(3);
  });

  it("throws TwilioApiError 404 when media missing (external/deleted)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(resp("Not Found", 404)) as unknown as typeof fetch;
    await expect(fetchRecordingMedia({ twilioApiBase: "https://api.twilio.com" } as never, SID, TOKEN, RE))
      .rejects.toMatchObject({ status: 404 });
  });
});

describe("deleteTwilioRecording", () => {
  const orig = globalThis.fetch;
  afterEach(() => { globalThis.fetch = orig; vi.restoreAllMocks(); });

  it("DELETEs the Recording resource", async () => {
    const mock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = mock as unknown as typeof fetch;
    await deleteTwilioRecording({ twilioApiBase: "https://api.twilio.com" } as never, SID, TOKEN, RE);
    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Recordings/${RE}.json`);
    expect(init.method).toBe("DELETE");
  });

  it("treats Twilio 404 on delete as success", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 404 })) as unknown as typeof fetch;
    await expect(deleteTwilioRecording({ twilioApiBase: "https://api.twilio.com" } as never, SID, TOKEN, RE)).resolves.toBeUndefined();
  });
});

describe("mapRecordingProxyError", () => {
  // ponytail: toMatchObject — impl also carries human message, test pins http+code contract.
  it("maps Twilio 404 to recording_not_found", () => {
    expect(mapRecordingProxyError(404)).toMatchObject({ http: 404, code: "recording_not_found" });
  });

  it("maps Twilio 401 to twilio_auth_failed (502)", () => {
    expect(mapRecordingProxyError(401)).toMatchObject({ http: 502, code: "twilio_auth_failed" });
  });

  it("maps other failures to twilio_media_failed (502)", () => {
    expect(mapRecordingProxyError(500)).toMatchObject({ http: 502, code: "twilio_media_failed" });
  });
});

describe("GET /api/calls/:id/recording cross-origin headers", () => {
  afterEach(() => { vi.clearAllMocks(); });

  it("serves audio with CORP cross-origin so Pages <audio> is not blocked", async () => {
    const { encrypt } = await import("../src/utils/crypto.js");
    mockPrisma.call.findFirst.mockResolvedValue({ id: "c1", userId: "u1", twilioRecordingSid: RE });
    mockPrisma.call.findUnique.mockResolvedValue({ id: "c1", userId: "u1", phoneNumberId: null });
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      userId: "u1", accountSid: SID, authTokenEnc: encrypt(TOKEN, SECRET),
    });
    const bytes = new Uint8Array([1, 2, 3]);
    globalThis.fetch = vi.fn().mockResolvedValue(resp(bytes, 200, { "content-type": "audio/mpeg" })) as unknown as typeof fetch;
    try {
      const app = Fastify();
      await app.register(cookie);
      await app.register(twilioMediaRoutes, { config: cfg });
      const token = signSession({ userId: "u1" }, SECRET, 3600);
      const res = await app.inject({
        method: "GET", url: "/api/calls/c1/recording",
        headers: { cookie: `session=${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
      expect(res.headers["content-type"]).toContain("audio/mpeg");
      await app.close();
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });
});
