import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../src/auth/session.js";
import type { Config } from "../src/config.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";

const SECRET = "test-secret";
const cfg = {
  publicBaseUrl: "https://example.com",
  sessionSecret: SECRET,
  twilioApiBase: "https://api.twilio.com",
} as unknown as Config;

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    call: { findMany: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
    phoneNumber: { findUnique: vi.fn() },
    twilioAccount: { findUnique: vi.fn(), findFirst: vi.fn() },
    agent: { findUnique: vi.fn() },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

const token = signSession({ userId: "u1" }, SECRET, 3600);
const apps: FastifyInstance[] = [];
afterEach(async () => { while (apps.length) await apps.pop()?.close(); });
beforeEach(() => { vi.clearAllMocks(); });
// ponytail: bulk-delete resolves creds per-call via resolveCredsForCall —
// legacy rows without phoneNumberId fall back to the user's account.
function mockLegacyCallRows(rows: Array<{ id: string; userId: string; twilioRecordingSid: string | null }>) {
  mockPrisma.call.findMany.mockResolvedValue(rows);
  mockPrisma.call.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    rows.find((r) => r.id === where.id) ?? null,
  );
}

describe("POST /api/calls/bulk-delete validation", () => {
  it("400s on missing/empty/oversized ids", async () => {
    const app = Fastify();
    apps.push(app);
    await app.register(cookie);
    await app.register(twilioMediaRoutes, { config: cfg });
    for (const body of [{}, { ids: [] }, { ids: "x" }, { ids: Array(101).fill("a") }]) {
      const res = await app.inject({
        method: "POST", url: "/api/calls/bulk-delete",
        headers: { cookie: `session=${token}`, "content-type": "application/json" },
        payload: body,
      });
      expect(res.statusCode).toBe(400);
    }
  });
  it("deletes owned rows and their Twilio recordings, returns ids", async () => {
    const { encrypt } = await import("../src/utils/crypto.js");
    mockLegacyCallRows([
      { id: "c1", userId: "u1", twilioRecordingSid: "RE111" },
      { id: "c2", userId: "u1", twilioRecordingSid: null },
    ]);
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      userId: "u1", accountSid: "ACxxx", authTokenEnc: encrypt("0".repeat(32), SECRET),
    });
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
        payload: { ids: ["c1", "c2", "c1"] },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ deleted: 2, warnings: [] });
      expect(fetchMock.mock.calls[0][0]).toContain("/Recordings/RE111.json");
      expect(mockPrisma.call.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ userId: "u1" }) }),
      );
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });
  it("keeps DB delete when Twilio recording delete fails (warning, not 502)", async () => {
    const { encrypt } = await import("../src/utils/crypto.js");
    mockLegacyCallRows([
      { id: "c9", userId: "u1", twilioRecordingSid: "RE999" },
    ]);
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      userId: "u1", accountSid: "ACxxx", authTokenEnc: encrypt("0".repeat(32), SECRET),
    });
    mockPrisma.call.deleteMany.mockResolvedValue({ count: 1 });
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 20003, message: "auth fails" }), { status: 403 }),
    ) as unknown as typeof fetch;
    try {
      const app = Fastify();
      apps.push(app);
      await app.register(cookie);
      await app.register(twilioMediaRoutes, { config: cfg });
      const res = await app.inject({
        method: "POST", url: "/api/calls/bulk-delete",
        headers: { cookie: `session=${token}`, "content-type": "application/json" },
        payload: { ids: ["c9"] },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { deleted: number; warnings: { id: string; step: string }[] };
      expect(body.deleted).toBe(1);
      expect(body.warnings).toHaveLength(1);
      expect(body.warnings[0]).toMatchObject({ id: "c9", step: "recording" });
      expect(mockPrisma.call.deleteMany).toHaveBeenCalled();
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });

  it("reports unknown ids as skipped and only deletes owned rows", async () => {
    const { encrypt } = await import("../src/utils/crypto.js");
    mockLegacyCallRows([
      { id: "c1", userId: "u1", twilioRecordingSid: null },
    ]);
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      userId: "u1", accountSid: "ACxxx", authTokenEnc: encrypt("0".repeat(32), SECRET),
    });
    mockPrisma.call.deleteMany.mockResolvedValue({ count: 1 });
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = Fastify();
      apps.push(app);
      await app.register(cookie);
      await app.register(twilioMediaRoutes, { config: cfg });
      const res = await app.inject({
        method: "POST", url: "/api/calls/bulk-delete",
        headers: { cookie: `session=${token}`, "content-type": "application/json" },
        payload: { ids: ["c1", "foreign-id"] },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { deleted: number; ids: string[]; skipped: string[] };
      expect(body.deleted).toBe(1);
      expect(body.ids).toEqual(["c1"]);
      expect(body.skipped).toEqual(["foreign-id"]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockPrisma.call.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ userId: "u1" }) }),
      );
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });

  it("warns but still deletes DB rows when no Twilio account exists", async () => {
    mockLegacyCallRows([
      { id: "c7", userId: "u1", twilioRecordingSid: "RE777" },
    ]);
    mockPrisma.twilioAccount.findFirst.mockResolvedValue(null);
    mockPrisma.call.deleteMany.mockResolvedValue({ count: 1 });
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const app = Fastify();
      apps.push(app);
      await app.register(cookie);
      await app.register(twilioMediaRoutes, { config: cfg });
      const res = await app.inject({
        method: "POST", url: "/api/calls/bulk-delete",
        headers: { cookie: `session=${token}`, "content-type": "application/json" },
        payload: { ids: ["c7"] },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { deleted: number; warnings: { id: string; step: string; message: string }[] };
      expect(body.deleted).toBe(1);
      expect(body.warnings).toHaveLength(1);
      expect(body.warnings[0]).toMatchObject({ id: "c7", step: "recording" });
      expect(body.warnings[0].message).toContain("twilio account unavailable");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockPrisma.call.deleteMany).toHaveBeenCalled();
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });

  it("skips in-progress calls: not deleted, listed in skippedInProgress, deleteMany excludes them", async () => {
    const { encrypt } = await import("../src/utils/crypto.js");
    mockLegacyCallRows([
      { id: "c1", userId: "u1", twilioRecordingSid: null, status: "in-progress" },
      { id: "c2", userId: "u1", twilioRecordingSid: "RE222", status: "completed" },
    ]);
    mockPrisma.twilioAccount.findFirst.mockResolvedValue({
      userId: "u1", accountSid: "ACxxx", authTokenEnc: encrypt("0".repeat(32), SECRET),
    });
    mockPrisma.call.deleteMany.mockResolvedValue({ count: 1 });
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
      const body = res.json() as {
        deleted: number; ids: string[]; skipped: string[]; skippedInProgress: string[]; warnings: unknown[];
      };
      expect(body.deleted).toBe(1);
      expect(body.skippedInProgress).toEqual(["c1"]);
      expect(body.ids).toEqual(["c2"]);
      expect(body.skipped).toEqual([]);
      // only the deletable call's recording is removed remotely
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toContain("/Recordings/RE222.json");
      // deleteMany must not include the in-progress call
      expect(mockPrisma.call.deleteMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.call.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: expect.objectContaining({ in: ["c2"] }) }),
        }),
      );
    } finally {
      (globalThis as { fetch?: unknown }).fetch = undefined;
    }
  });
});
