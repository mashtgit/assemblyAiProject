import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";

// Task 5: Twilio webhooks are POST-only. GET duplicates skipped signature
// validation, so they must not exist (404). WS handshake stays on GET.
const cfg = {
  publicBaseUrl: "https://example.com",
  nodeEnv: "test",
} as Config;

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(websocket);
  await app.register(twilioMediaRoutes, { config: cfg });
  return app;
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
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
