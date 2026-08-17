import fastifyCookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { signSession } from "../src/auth/session.js";
import { authGuard } from "../src/auth/middleware.js";

const SECRET = "test-secret-123";

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(fastifyCookie);
  app.decorateRequest("userId", null);
  app.addHook("preHandler", authGuard({ secret: SECRET }));
  app.get("/protected", async (req) => ({ userId: req.userId }));
  return app;
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
});

describe("authGuard", () => {
  it("allows request with a valid session cookie", async () => {
    const app = await buildApp();
    apps.push(app);
    const token = signSession({ userId: "u_1" }, SECRET, 3600);
    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { cookie: `session=${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ userId: "u_1" });
  });

  it("rejects request without a session cookie", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({ method: "GET", url: "/protected" });
    expect(res.statusCode).toBe(401);
  });

  it("rejects request with an invalid cookie", async () => {
    const app = await buildApp();
    apps.push(app);
    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { cookie: "session=not-a-valid-token" },
    });
    expect(res.statusCode).toBe(401);
  });
});
