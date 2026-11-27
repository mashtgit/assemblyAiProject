import websocket from "@fastify/websocket";
import Fastify from "fastify";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { Config } from "../src/config.js";
import { twilioMediaRoutes } from "../src/routes/twilioMedia.routes.js";
import { createMediaStreamToken } from "../src/voice/mediaToken.js";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    agent: { findUnique: vi.fn() },
    call: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
  },
}));
vi.mock("../src/db/client.js", () => ({ prisma: mockPrisma }));

const apps: ReturnType<typeof Fastify>[] = [];
const sockets: WebSocket[] = [];
const serverSockets: WebSocket[] = [];

async function openSocket(path = "/media-stream"): Promise<WebSocket> {
  const app = Fastify();
  await app.register(websocket);
  await app.register(twilioMediaRoutes, {
    config: {
      publicBaseUrl: "https://voice.example.com",
      nodeEnv: "test",
      sessionSecret: "test-session-secret",
    } as Config,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  app.websocketServer.on("connection", (serverSocket) => serverSockets.push(serverSocket));
  apps.push(app);
  const { port } = app.server.address() as AddressInfo;
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  sockets.push(socket);
  return socket;
}

function closed(socket: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    socket.once("close", (code, reason) => resolve({ code, reason: String(reason) }));
  });
}

function closeSettled(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 1000);
    socket.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

afterEach(async () => {
  await Promise.all([...sockets.splice(0), ...serverSockets.splice(0)].map(async (socket) => {
    if (socket.readyState !== WebSocket.CLOSED) socket.close();
    await closeSettled(socket);
  }));
  while (apps.length) await apps.pop()?.close();
  vi.clearAllMocks();
});

describe("Twilio media-stream authentication", () => {
  it("rejects a start frame without a valid signed call token", async () => {
    const socket = await openSocket();
    const close = closed(socket);
    socket.send(JSON.stringify({
      event: "start",
      start: {
        streamSid: "MZ1",
        callSid: "CA1",
        customParameters: { callId: "call-1", agentId: "agent-1", token: "invalid" },
      },
    }));
    await expect(close).resolves.toEqual({ code: 1008, reason: "invalid media token" });
  });

  it("closes clients that flood media before an authenticated start", async () => {
    const socket = await openSocket();
    const close = closed(socket);
    for (let index = 0; index < 51; index += 1) {
      socket.send(JSON.stringify({ event: "media", media: { payload: "AAAA" } }));
    }
    await expect(close).resolves.toEqual({ code: 1008, reason: "start required before media" });
  });

  it("accepts a correctly signed token before resolving the agent", async () => {
    mockPrisma.agent.findUnique.mockResolvedValue(null);
    const socket = await openSocket();
    const close = closed(socket);
    const token = createMediaStreamToken("call-1", "agent-1", "test-session-secret");
    socket.send(JSON.stringify({
      event: "start",
      start: {
        streamSid: "MZ2",
        callSid: "CA2",
        customParameters: { callId: "call-1", agentId: "agent-1", token },
      },
    }));
    await expect(close).resolves.toEqual({ code: 1008, reason: "agent not found" });
    expect(mockPrisma.agent.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "agent-1" },
    }));
  });

  it("never sets up a bridge or writes call status without an authenticated start", async () => {
    const socket = await openSocket("/media-stream?callId=call-1&agentId=agent-1&token=invalid");
    const close = closed(socket);
    socket.close();
    await close;
    expect(mockPrisma.agent.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.call.updateMany).not.toHaveBeenCalled();
  });
});
