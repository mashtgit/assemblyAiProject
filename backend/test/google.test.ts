import Fastify, { type FastifyInstance } from "fastify";
import fastifyCookie from "@fastify/cookie";
import { afterEach, describe, expect, it } from "vitest";
import { buildGoogleAuthUrl, normalizeProfile } from "../src/auth/google.js";
import type { Config } from "../src/config.js";
import authRoutes from "../src/routes/auth.routes.js";

describe("google", () => {
  const cfg = {
    clientId: "client-123",
    redirectUri: "http://localhost:3000/auth/google/callback",
  };

  it("builds an auth url with required params", () => {
    const url = new URL(buildGoogleAuthUrl(cfg, "state-xyz"));
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("redirect_uri")).toBe(cfg.redirectUri);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("state-xyz");
    expect(url.searchParams.get("scope")).toContain("openid");
  });

  it("normalizes Google id_token claims into a profile", () => {
    const profile = normalizeProfile({
      sub: "g-42",
      email: "user@example.com",
      name: "Jane Doe",
      picture: "https://example.com/avatar.png",
    });
    expect(profile).toEqual({
      googleId: "g-42",
      email: "user@example.com",
      name: "Jane Doe",
      avatarUrl: "https://example.com/avatar.png",
    });
  });

  it("tolerates missing name and picture", () => {
    const profile = normalizeProfile({ sub: "g-7", email: "x@y.com" });
    expect(profile.name).toBeNull();
    expect(profile.avatarUrl).toBeNull();
  });
});

describe("oauth state", () => {
  const cfg = {
    frontendUrl: "http://localhost:3000",
    sessionSecret: "test-secret-123",
    sessionTtlSeconds: 3600,
    google: {
      clientId: "client-123",
      clientSecret: "secret-123",
      redirectUri: "http://localhost:3000/auth/google/callback",
    },
  } as Config;

  async function buildApp(): Promise<FastifyInstance> {
    const app = Fastify();
    await app.register(fastifyCookie);
    await app.register(authRoutes, { config: cfg });
    return app;
  }

  const apps: FastifyInstance[] = [];
  afterEach(async () => {
    while (apps.length) await apps.pop()?.close();
  });

  function oauthCookie(res: {
    headers: Record<string, string | string[] | undefined>;
  }): string | null {
    const raw = res.headers["set-cookie"];
    const cookies = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
    const hit = cookies.find((c) => String(c).startsWith("oauth_state="));
    return hit ? String(hit).split(";")[0].split("=")[1] : null;
  }

  it("sets oauth_state cookie matching the state param", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/auth/google" });
    expect(res.statusCode).toBe(302);
    const cookieState = oauthCookie(res);
    expect(cookieState).toMatch(/^[0-9a-f]{32}$/);
    const location = new URL(res.headers.location as string);
    expect(location.searchParams.get("state")).toBe(cookieState);
  });

  it("rejects callback without state cookie", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET",
      url: "/auth/google/callback?code=code-123&state=state-xyz",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid state" });
  });

  it("rejects callback with mismatched state", async () => {
    const app = await buildApp();
    apps.push(app);
    const start = await app.inject({ method: "GET", url: "/auth/google" });
    const real = oauthCookie(start);
    expect(real).toBeTruthy();
    const res = await app.inject({
      method: "GET",
      url: "/auth/google/callback?code=code-123&state=forged",
      headers: { cookie: `oauth_state=${real}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid state" });
  });
});
