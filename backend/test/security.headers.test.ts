import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUTH_RATE_LIMIT_MAX,
  RATE_LIMIT_MAX,
  registerSecurity,
  shouldSkipRateLimit,
} from "../src/security.js";

async function buildApp(max = 3, frontendUrl = "https://callmax.pages.dev"): Promise<FastifyInstance> {
  const app = Fastify();
  await registerSecurity(app, { max, timeWindow: "1 minute", frontendUrl });
  app.get("/ping", async () => ({ ok: true }));
  app.post("/ping", async () => ({ ok: true }));
  // (CSP report route is registered by registerSecurity itself)
  app.post("/twilio/voice", async () => ({ ok: true }));
  app.get("/media-stream", async () => ({ ok: true }));
  return app;
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("security headers + rate-limit", () => {
  it("exposes production defaults (300/min global, 30/min auth)", () => {
    expect(RATE_LIMIT_MAX).toBe(300);
    expect(AUTH_RATE_LIMIT_MAX).toBe(30);
  });

  it("sets helmet headers", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/ping" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBeDefined();
    // ponytail: Pages <audio> грузится кросс-доменно — CORP обязан быть cross-origin,
    // иначе браузер блочит запись (ERR_BLOCKED_BY_RESPONSE при 200 OK).
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
  });

  it("returns 429 after burst on normal routes", async () => {
    const app = await buildApp(3);
    apps.push(app);
    for (let i = 0; i < 3; i++) {
      const r = await app.inject({ method: "GET", url: "/ping" });
      expect(r.statusCode).toBe(200);
    }
    const limited = await app.inject({ method: "GET", url: "/ping" });
    expect(limited.statusCode).toBe(429);
  });

  it("skips rate-limit for Twilio webhooks and media-stream", () => {
    expect(shouldSkipRateLimit("/twilio/voice")).toBe(true);
    expect(shouldSkipRateLimit("/twilio/status")).toBe(true);
    expect(shouldSkipRateLimit("/twilio/recording-callback")).toBe(true);
    expect(shouldSkipRateLimit("/twilio/transcript?bodySHA256=abc")).toBe(true);
    expect(shouldSkipRateLimit("/media-stream?callId=1&agentId=2")).toBe(true);
    expect(shouldSkipRateLimit("/api/calls")).toBe(false);
    expect(shouldSkipRateLimit("/ping")).toBe(false);
  });

  it("rejects mutating requests from a foreign Origin (CSRF)", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST",
      url: "/ping",
      headers: { origin: "https://evil.example.com", "content-type": "application/x-www-form-urlencoded" },
      payload: "a=1",
    });
    expect(res.statusCode).toBe(403);
  });

  it("allows mutating requests from the frontend Origin and without any Origin", async () => {
    const app = await buildApp();
    apps.push(app);
    const fromFrontend = await app.inject({
      method: "POST",
      url: "/ping",
      headers: { origin: "https://callmax.pages.dev" },
    });
    expect(fromFrontend.statusCode).toBe(200);
    const noOrigin = await app.inject({ method: "POST", url: "/ping" });
    expect(noOrigin.statusCode).toBe(200);
  });

  it("allows https localhost origins when the frontend itself is local", async () => {
    const app = await buildApp(10, "http://localhost:5173");
    apps.push(app);
    const res = await app.inject({
      method: "POST",
      url: "/ping",
      headers: { origin: "https://localhost:3000" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("does not block safe methods from foreign Origins", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/ping", headers: { origin: "https://evil.example.com" } });
    expect(res.statusCode).toBe(200);
  });

  it("accepts CSP reports without auth (browser collector endpoint)", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "POST",
      url: "/csp-report",
      headers: { "content-type": "application/csp-report", origin: "https://callmax.pages.dev" },
      payload: JSON.stringify({ "csp-report": { "document-uri": "https://callmax.pages.dev/", "violated-directive": "script-src" } }),
    });
    expect(res.statusCode).toBe(204);
  });

  it("does not 429 Twilio/WS routes even after burst", async () => {
    const app = await buildApp(2);
    apps.push(app);
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({ method: "POST", url: "/twilio/voice" });
      expect(r.statusCode).toBe(200);
    }
    const ws = await app.inject({ method: "GET", url: "/media-stream" });
    expect(ws.statusCode).toBe(200);
  });
});
