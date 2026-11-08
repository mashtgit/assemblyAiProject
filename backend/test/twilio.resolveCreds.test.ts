import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import {
  lookupAuthTokenByAccountSid,
  resolveCredsForCall,
  resolveCredsForNumber,
} from "../src/twilio/resolveCreds.js";
import { encrypt } from "../src/utils/crypto.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";

const SECRET = "test-secret";
const cfg = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
} as unknown as Config;

const MASTER_SID = "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SUB_SID = "ACbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const CALLMAX_SID = "ACcccccccccccccccccccccccccccccccc";
const MASTER_TOKEN = "m".repeat(32);
const SUB_TOKEN = "s".repeat(32);
const CALLMAX_TOKEN = "c".repeat(32);

// callmax pool env configured (Stage A)
const cfgPool = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
  callmaxTwilio: { accountSid: CALLMAX_SID, authToken: CALLMAX_TOKEN },
} as unknown as Config;
// callmax env configured but EMPTY (= not configured)
const cfgNoPool = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
  callmaxTwilio: { accountSid: "", authToken: "" },
} as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    call: { findUnique: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    phoneNumber: { findUnique: vi.fn() },
    twilioAccount: { findUnique: vi.fn(), findFirst: vi.fn() },
    agent: { findUnique: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

beforeEach(() => {
  vi.resetAllMocks();
  mockPrisma.call.findUnique.mockResolvedValue(null);
  mockPrisma.phoneNumber.findUnique.mockResolvedValue(null);
  mockPrisma.twilioAccount.findUnique.mockResolvedValue(null);
  mockPrisma.twilioAccount.findFirst.mockResolvedValue(null);
});

describe("resolveCredsForNumber", () => {
  it("resolves sub creds via phoneNumber, not user legacy", async () => {
    mockPrisma.phoneNumber.findUnique.mockResolvedValue({
      id: "pn1", userId: "u1", twilioAccountId: "accSub",
    });
    mockPrisma.twilioAccount.findUnique.mockResolvedValue({
      id: "accSub", userId: "u1", accountSid: SUB_SID, authTokenEnc: encrypt(SUB_TOKEN, SECRET),
    });
    const c = await resolveCredsForNumber("pn1", cfg);
    expect(c).toEqual({ accountSid: SUB_SID, authToken: SUB_TOKEN });
    expect(mockPrisma.twilioAccount.findFirst).not.toHaveBeenCalled();
  });

  it("legacy null twilioAccountId falls back to user account", async () => {
    mockPrisma.phoneNumber.findUnique.mockResolvedValue({
      id: "pnLegacy", userId: "u1", twilioAccountId: null,
    });
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      id: "accMaster", userId: "u1", accountSid: MASTER_SID, authTokenEnc: encrypt(MASTER_TOKEN, SECRET),
    });
    const c = await resolveCredsForNumber("pnLegacy", cfg);
    expect(c).toEqual({ accountSid: MASTER_SID, authToken: MASTER_TOKEN });
    expect(mockPrisma.twilioAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: "u1" }) }),
    );
  });

  it("unknown number returns null (caller maps to no-agent, not 500)", async () => {
    await expect(resolveCredsForNumber("nope", cfg)).resolves.toBeNull();
  });

  it("decrypt failure returns null", async () => {
    mockPrisma.phoneNumber.findUnique.mockResolvedValue({
      id: "pn1", userId: "u1", twilioAccountId: "accSub",
    });
    mockPrisma.twilioAccount.findUnique.mockResolvedValue({
      id: "accSub", userId: "u1", accountSid: SUB_SID, authTokenEnc: "garbage-ciphertext",
    });
    await expect(resolveCredsForNumber("pn1", cfg)).resolves.toBeNull();
  });
});

describe("resolveCredsForCall", () => {
  it("resolves via call phoneNumber", async () => {
    mockPrisma.call.findUnique.mockResolvedValue({ id: "c1", userId: "u1", phoneNumberId: "pn1" });
    mockPrisma.phoneNumber.findUnique.mockResolvedValue({
      id: "pn1", userId: "u1", twilioAccountId: "accSub",
    });
    mockPrisma.twilioAccount.findUnique.mockResolvedValue({
      id: "accSub", userId: "u1", accountSid: SUB_SID, authTokenEnc: encrypt(SUB_TOKEN, SECRET),
    });
    await expect(resolveCredsForCall("c1", cfg)).resolves.toEqual({
      accountSid: SUB_SID, authToken: SUB_TOKEN,
    });
  });

  it("legacy call without phoneNumberId falls back to user account", async () => {
    mockPrisma.call.findUnique.mockResolvedValue({ id: "c0", userId: "u1", phoneNumberId: null });
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      id: "accMaster", userId: "u1", accountSid: MASTER_SID, authTokenEnc: encrypt(MASTER_TOKEN, SECRET),
    });
    await expect(resolveCredsForCall("c0", cfg)).resolves.toEqual({
      accountSid: MASTER_SID, authToken: MASTER_TOKEN,
    });
  });

  it("unknown call returns null", async () => {
    await expect(resolveCredsForCall("nope", cfg)).resolves.toBeNull();
  });
});

describe("lookupAuthTokenByAccountSid", () => {
  it("returns decrypted token for known sid", async () => {
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      id: "accSub", userId: "u1", accountSid: SUB_SID, authTokenEnc: encrypt(SUB_TOKEN, SECRET),
    });
    await expect(lookupAuthTokenByAccountSid(SUB_SID, cfg)).resolves.toBe(SUB_TOKEN);
  });

  it("returns null for unknown sid or decrypt failure", async () => {
    await expect(lookupAuthTokenByAccountSid("ACunknown", cfg)).resolves.toBeNull();
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      id: "accSub", userId: "u1", accountSid: SUB_SID, authTokenEnc: "garbage-ciphertext",
    });
    await expect(lookupAuthTokenByAccountSid(SUB_SID, cfg)).resolves.toBeNull();
  });
});

describe("callmax pool (Stage A)", () => {
  it("callmax number (saasNumberId) uses CALLMAX_TWILIO_* creds, never legacy fallback", async () => {
    mockPrisma.phoneNumber.findUnique.mockResolvedValue({
      id: "pnPool", userId: "u1", twilioAccountId: null, saasNumberId: "sn1",
    });
    const c = await resolveCredsForNumber("pnPool", cfgPool);
    expect(c).toEqual({ accountSid: CALLMAX_SID, authToken: CALLMAX_TOKEN });
    expect(mockPrisma.twilioAccount.findFirst).not.toHaveBeenCalled();
  });

  it("callmax number without env config returns null, does not throw or fall back", async () => {
    mockPrisma.phoneNumber.findUnique.mockResolvedValue({
      id: "pnPool", userId: "u1", twilioAccountId: null, saasNumberId: "sn1",
    });
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      id: "accMaster", userId: "u1", accountSid: MASTER_SID, authTokenEnc: encrypt(MASTER_TOKEN, SECRET),
    });
    await expect(resolveCredsForNumber("pnPool", cfgNoPool)).resolves.toBeNull();
    expect(mockPrisma.twilioAccount.findFirst).not.toHaveBeenCalled();
  });

  it("own numbers unaffected even when callmax env is present (regression)", async () => {
    mockPrisma.phoneNumber.findUnique.mockResolvedValue({
      id: "pn1", userId: "u1", twilioAccountId: "accSub", saasNumberId: null,
    });
    mockPrisma.twilioAccount.findUnique.mockResolvedValue({
      id: "accSub", userId: "u1", accountSid: SUB_SID, authTokenEnc: encrypt(SUB_TOKEN, SECRET),
    });
    await expect(resolveCredsForNumber("pn1", cfgPool)).resolves.toEqual({
      accountSid: SUB_SID, authToken: SUB_TOKEN,
    });
  });

  it("lookupAuthTokenByAccountSid returns callmax env token without DB", async () => {
    await expect(lookupAuthTokenByAccountSid(CALLMAX_SID, cfgPool)).resolves.toBe(CALLMAX_TOKEN);
    expect(mockPrisma.twilioAccount.findFirst).not.toHaveBeenCalled();
  });

  it("lookupAuthTokenByAccountSid ignores non-callmax sids when env set", async () => {
    await expect(lookupAuthTokenByAccountSid(SUB_SID, cfgPool)).resolves.toBeNull();
  });

  it("lookupAuthTokenByAccountSid without callmaxTwilio in cfg stays on DB path", async () => {
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      id: "accMaster", userId: "u1", accountSid: MASTER_SID, authTokenEnc: encrypt(MASTER_TOKEN, SECRET),
    });
    await expect(lookupAuthTokenByAccountSid(MASTER_SID, cfg)).resolves.toBe(MASTER_TOKEN);
  });
});

describe("bulk-delete per-call resolution", () => {
  const token = signSession({ userId: "u1" }, SECRET, 3600);
  const apps: FastifyInstance[] = [];
  afterEach(async () => { while (apps.length) await apps.pop()?.close(); });

  it("two calls on different subs use two different tokens", async () => {
    mockPrisma.call.findMany.mockResolvedValue([
      { id: "c1", userId: "u1", phoneNumberId: "pn1", twilioRecordingSid: "RE111" },
      { id: "c2", userId: "u1", phoneNumberId: "pn2", twilioRecordingSid: "RE222" },
    ]);
    mockPrisma.call.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "c1"
        ? { id: "c1", userId: "u1", phoneNumberId: "pn1" }
        : { id: "c2", userId: "u1", phoneNumberId: "pn2" },
    );
    mockPrisma.phoneNumber.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "pn1"
        ? { id: "pn1", userId: "u1", twilioAccountId: "accA" }
        : { id: "pn2", userId: "u1", twilioAccountId: "accB" },
    );
    mockPrisma.twilioAccount.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === "accA"
        ? { id: "accA", userId: "u1", accountSid: MASTER_SID, authTokenEnc: encrypt(MASTER_TOKEN, SECRET) }
        : { id: "accB", userId: "u1", accountSid: SUB_SID, authTokenEnc: encrypt(SUB_TOKEN, SECRET) },
    );
    mockPrisma.call.deleteMany.mockResolvedValue({ count: 2 });
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = Fastify();
      apps.push(app);
      await app.register(cookie);
      await app.register(twilioMediaRoutes, { config: cfg });
      const res = await app.inject({
        method: "POST", url: "/api/calls/bulk-delete",
        headers: { cookie: `session=${token}`, "content-type": "application/json" },
        payload: { ids: ["c1", "c2"] },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ deleted: 2, warnings: [] });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [url1, url2] = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(url1).toContain(MASTER_SID);
      expect(url2).toContain(SUB_SID);
      const [auth1, auth2] = fetchMock.mock.calls.map(
        (c) => String((c[1] as { headers: Record<string, string> }).headers.authorization),
      );
      expect(auth1).not.toBe(auth2);
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });
});
