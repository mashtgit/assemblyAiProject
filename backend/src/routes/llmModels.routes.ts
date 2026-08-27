import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { encrypt, last4 } from "../utils/crypto.js";

function isHttpsPublic(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost")) return false;
    if (host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("172.")) return false;
    return true;
  } catch {
    return false;
  }
}

export const llmModelsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  app.get("/api/llm-models", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const list = await prisma.externalLlmModel.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: "asc" } });
    // write-only: don't return apiKeyEnc, return hasKey + last4
    return {
      models: list.map((m) => ({
        id: m.id,
        name: m.name,
        modelId: m.modelId,
        baseUrl: m.baseUrl,
        apiKeyLast4: m.apiKeyLast4,
        hasKey: !!m.apiKeyEnc,
        createdAt: m.createdAt,
      })),
    };
  });

  app.post("/api/llm-models", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { name, modelId, baseUrl, apiKey } = req.body as { name?: string; modelId?: string; baseUrl?: string; apiKey?: string };
    if (!name?.trim() || !modelId?.trim() || !baseUrl?.trim() || !apiKey?.trim()) {
      return reply.code(400).send({ error: "name, modelId, baseUrl, apiKey required" });
    }
    if (!isHttpsPublic(baseUrl.trim())) return reply.code(400).send({ error: "baseUrl must be https public host" });
    if (apiKey.trim().length < 8) return reply.code(400).send({ error: "apiKey too short" });

    const enc = encrypt(apiKey.trim(), config.sessionSecret);
    const l4 = last4(apiKey.trim());

    try {
      const created = await prisma.externalLlmModel.create({
        data: { userId: req.userId!, name: name.trim(), modelId: modelId.trim(), baseUrl: baseUrl.trim(), apiKeyEnc: enc, apiKeyLast4: l4 },
      });
      return { model: { id: created.id, name: created.name, modelId: created.modelId, baseUrl: created.baseUrl, apiKeyLast4: created.apiKeyLast4 } };
    } catch (e: unknown) {
      const msg = String((e as Error).message ?? "");
      if (msg.includes("Unique constraint")) return reply.code(409).send({ error: "name already exists" });
      throw e;
    }
  });

  app.put("/api/llm-models/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.externalLlmModel.findFirst({ where: { id, userId: req.userId! } });
    if (!existing) return reply.code(404).send({ error: "not found" });

    const { name, modelId, baseUrl, apiKey } = req.body as { name?: string; modelId?: string; baseUrl?: string; apiKey?: string };

    let newName = existing.name;
    let newModelId = existing.modelId;
    let newBaseUrl = existing.baseUrl;
    let newEnc = existing.apiKeyEnc;
    let newLast4 = existing.apiKeyLast4;

    if (name !== undefined) {
      if (!name.trim()) return reply.code(400).send({ error: "name empty" });
      newName = name.trim();
    }
    if (modelId !== undefined) {
      if (!modelId.trim()) return reply.code(400).send({ error: "modelId empty" });
      newModelId = modelId.trim();
    }
    if (baseUrl !== undefined) {
      if (!baseUrl.trim() || !isHttpsPublic(baseUrl.trim())) return reply.code(400).send({ error: "baseUrl must be https public" });
      newBaseUrl = baseUrl.trim();
    }
    // ponytail: if apiKey empty or missing → keep old (round-trip for PUT /v1/agents)
    if (apiKey !== undefined && apiKey.trim() !== "") {
      if (apiKey.trim().length < 8) return reply.code(400).send({ error: "apiKey too short" });
      newEnc = encrypt(apiKey.trim(), config.sessionSecret);
      newLast4 = last4(apiKey.trim());
    }
    // If apiKey is explicitly "" or undefined, we keep old enc — per spec, PUT without apiKey must resend old decrypted key to AssemblyAI
    // But for DB update, we don't change it.

    try {
      const updated = await prisma.externalLlmModel.update({
        where: { id },
        data: { name: newName, modelId: newModelId, baseUrl: newBaseUrl, apiKeyEnc: newEnc, apiKeyLast4: newLast4 },
      });
      return { model: { id: updated.id, name: updated.name, modelId: updated.modelId, baseUrl: updated.baseUrl, apiKeyLast4: updated.apiKeyLast4 } };
    } catch (e: unknown) {
      const msg = String((e as Error).message ?? "");
      if (msg.includes("Unique constraint")) return reply.code(409).send({ error: "name already exists" });
      throw e;
    }
  });

  app.delete("/api/llm-models/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.externalLlmModel.findFirst({ where: { id, userId: req.userId! } });
    if (!existing) return reply.code(404).send({ error: "not found" });
    const used = await prisma.agent.findFirst({ where: { userId: req.userId!, externalLlmModelId: id } });
    if (used) return reply.code(400).send({ error: "model is used by agent, detach first" });
    await prisma.externalLlmModel.delete({ where: { id } });
    return { ok: true };
  });


};
