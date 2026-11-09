import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { decrypt } from "../utils/crypto.js";
import { createAssemblyAgent, END_CALL_TOOL, updateAssemblyAgent, deleteAssemblyAgent, ensureRemoteAgent, remoteSyncNeeded } from "../assemblyai/client.js";
import { isAllowedGatewayModelId } from "../assemblyai/gatewayModels.js";
import { ensureRecordingConfig, ensureTranscriptionConfig, resolveMediaFlags } from "../twilio/voiceConfigs.js";
import { resolveCredsForNumber } from "../twilio/resolveCreds.js";
import { resolveClientTwilioNumber, syncAgentNumberSources } from "../agents/numberSources.js";
import { normalizeE164, type ValidationError } from "../validators/twilio.js";

const VOICES = new Set([
  "alba","eve","george","jane","jean","mary","michael","anna","charles","paul","vera","giovanni","lola","juergen","rafael","estelle",
]);

const FALLBACKS = new Set(["forward","agent_pool","queue","voicemail"]);
const DIRECTIONS = new Set(["inbound","outbound"]);
const LLM_MODES = new Set(["managed","gateway","custom"]);

function buildLlm(
  agent: { llmMode: string; llmGatewayModelId: string | null; externalLlmModelId: string | null },
  external: { baseUrl: string; modelId: string; apiKeyEnc: string } | null,
  config: Config
): { base_url: string; model: string; api_key: string }[] {
  if (agent.llmMode === "managed") return [];
  if (agent.llmMode === "gateway" && agent.llmGatewayModelId) {
    // ponytail: use gateway endpoint, api_key = ASSEMBLYAI_API_KEY
    return [{ base_url: "https://llm-gateway.assemblyai.com/v1", model: agent.llmGatewayModelId, api_key: config.assemblyAiApiKey }];
  }
  if (agent.llmMode === "custom" && external) {
    const key = decrypt(external.apiKeyEnc, config.sessionSecret);
    return [{ base_url: external.baseUrl, model: external.modelId, api_key: key }];
  }
  return [];
}

async function isGatewayModelAllowed(modelId: string): Promise<boolean> {
  try {
    const row = await prisma.gatewayLlmModel.findUnique({ where: { modelId } });
    if (row) return row.toolUse;
  } catch {
    // ponytail: table not yet migrated -> static whitelist fallback, never 500 the save
  }
  return isAllowedGatewayModelId(modelId);
}

// Publish DB patch: assemblyAgentId changes ONLY when the remote agent was
// recreated (stale 404). A plain update keeps the id — the number binding and
// call routing depend on it.
export function buildPublishUpdate(
  snapshot: Record<string, unknown>,
  ensured: { id: string; recreated: boolean },
): Record<string, unknown> {
  const data: Record<string, unknown> = {
    status: "active",
    publishedConfig: { ...snapshot, assemblyAgentId: ensured.id } as never,
    publishedAt: new Date(),
  };
  if (ensured.recreated) data.assemblyAgentId = ensured.id;
  return data;
}

export const agentsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  app.get("/api/agents", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const list = await prisma.agent.findMany({
      where: { userId: req.userId! },
      orderBy: { createdAt: "desc" },
      include: { defaultNumber: true, reserveNumber: true, externalLlmModel: { select: { id: true, name: true, modelId: true } } },
    });
    return { agents: list };
  });

  app.get("/api/agents/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = await prisma.agent.findFirst({ where: { id, userId: req.userId! }, include: { defaultNumber: true, reserveNumber: true, externalLlmModel: { select: { id: true, name: true, modelId: true, baseUrl: true } } } });
    if (!agent) return reply.code(404).send({ error: "not found" });
    return { agent };
  });

  app.post("/api/agents", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const b = req.body as Record<string, unknown>;
    const name = String(b.name ?? "").trim();
    const systemPrompt = String(b.systemPrompt ?? "").trim();
    const greeting = String(b.greeting ?? "").trim();
    const voice = String(b.voice ?? "alba").trim();
    const llmMode = String(b.llmMode ?? "managed").trim();
    const llmGatewayModelId = b.llmGatewayModelId ? String(b.llmGatewayModelId).trim() : null;
    const externalLlmModelId = b.externalLlmModelId ? String(b.externalLlmModelId).trim() : null;
    const defaultNumberId = b.defaultNumberId ? String(b.defaultNumberId).trim() : null;
    const reserveNumberId = b.reserveNumberId ? String(b.reserveNumberId).trim() : null;
    const maxConcurrentCalls = Number(b.maxConcurrentCalls ?? 1);
    const fallbackStrategy = String(b.fallbackStrategy ?? "forward").trim();
    const direction = String(b.direction ?? "inbound").trim();
    let clientNumber: string | null = null;
    if (b.clientNumber !== undefined && b.clientNumber !== null && String(b.clientNumber).trim() !== "") {
      try { clientNumber = normalizeE164(String(b.clientNumber)); } catch (e) {
        const err = e as ValidationError;
        return reply.code(400).send({ error: err.message, code: err.code });
      }
    }
    const callRecord = Boolean(b.callRecord);
    const callTranscript = Boolean(b.callTranscript);
    const maxDurationSeconds = Number(b.maxDurationSeconds ?? 180);

    if (!name) return reply.code(400).send({ error: "name required" });
    if (!systemPrompt) return reply.code(400).send({ error: "systemPrompt required" });
    if (!greeting) return reply.code(400).send({ error: "greeting required" });
    if (!VOICES.has(voice)) return reply.code(400).send({ error: `voice must be one of ${[...VOICES].join(", ")}` });
    if (!LLM_MODES.has(llmMode)) return reply.code(400).send({ error: "llmMode invalid" });
    if (llmMode === "gateway" && !llmGatewayModelId) return reply.code(400).send({ error: "llmGatewayModelId required for gateway" });
    if (llmMode === "gateway" && llmGatewayModelId && !(await isGatewayModelAllowed(llmGatewayModelId))) {
      return reply.code(400).send({ error: `unknown gateway model ${llmGatewayModelId}`, code: "unknown_gateway_model" });
    }
    if (llmMode === "custom") {
      if (!externalLlmModelId) return reply.code(400).send({ error: "externalLlmModelId required for custom" });
      const ex = await prisma.externalLlmModel.findFirst({ where: { id: externalLlmModelId, userId: req.userId! } });
      if (!ex) return reply.code(400).send({ error: "externalLlmModel not found" });
    }
    if (!FALLBACKS.has(fallbackStrategy)) return reply.code(400).send({ error: "fallbackStrategy invalid" });
    if (!DIRECTIONS.has(direction)) return reply.code(400).send({ error: "direction must be inbound or outbound" });
    if (!Number.isInteger(maxConcurrentCalls) || maxConcurrentCalls < 1 || maxConcurrentCalls > 10) return reply.code(400).send({ error: "maxConcurrentCalls 1-10" });
    if (!Number.isInteger(maxDurationSeconds) || maxDurationSeconds < 60 || maxDurationSeconds > 10800) return reply.code(400).send({ error: "maxDurationSeconds 60-10800" });

    let resolvedDefaultNumberId = defaultNumberId;
    if (b.defaultNumber !== undefined) {
      const raw = b.defaultNumber === null ? "" : String(b.defaultNumber).trim();
      if (raw) {
        try { resolvedDefaultNumberId = await resolveClientTwilioNumber(req.userId!, raw); }
        catch (e) { return reply.code(400).send({ error: (e as Error).message, code: "invalid_default_number" }); }
      }
      // empty/null keeps defaultNumberId — Main sends defaultNumber: null with a pool id.
    }

    if (resolvedDefaultNumberId) {
      const pn = await prisma.phoneNumber.findFirst({ where: { id: resolvedDefaultNumberId, userId: req.userId! } });
      if (!pn) return reply.code(400).send({ error: "defaultNumber not found" });
    }
    if (reserveNumberId) {
      const pn = await prisma.phoneNumber.findFirst({ where: { id: reserveNumberId, userId: req.userId! } });
      if (!pn) return reply.code(400).send({ error: "reserveNumber not found" });
    }

    await syncAgentNumberSources(req.userId!, resolvedDefaultNumberId, clientNumber);

    // Media flags: transcript requires record (auto-enable / cascade), then provision
    // shared Twilio voice configs. Flags become true only after successful provisioning.
    const resolved = resolveMediaFlags(
      { callRecord: false, callTranscript: false },
      { callRecord, callTranscript },
    );
    let recordingConfigId: string | null = null;
    let transcriptionConfigId: string | null = null;
    if (resolved.callRecord || resolved.callTranscript) {
      // voice.twilio.com needs the owning account's creds — they live on the
      // default number's TwilioAccount, so a number is required (not userId).
      if (!resolvedDefaultNumberId) return reply.code(409).send({ error: "defaultNumber required for recording/transcription", code: "default_number_required" });
      const pn = await prisma.phoneNumber.findFirst({ where: { id: resolvedDefaultNumberId, userId: req.userId! } });
      const creds = pn ? await resolveCredsForNumber(pn.id, config) : null;
      if (!creds) return reply.code(409).send({ error: "twilio account required for recording/transcription", code: "twilio_account_missing" });
      try {
        if (resolved.callRecord) {
          recordingConfigId = (await ensureRecordingConfig(creds.accountSid, creds.authToken, `${config.publicBaseUrl}/twilio/recording-callback`)).id;
          if (pn?.twilioAccountId) await prisma.twilioAccount.update({ where: { id: pn.twilioAccountId }, data: { recordingConfigId } });
        }
        if (resolved.callTranscript) {
          transcriptionConfigId = (await ensureTranscriptionConfig(creds.accountSid, creds.authToken, `${config.publicBaseUrl}/twilio/transcript`)).id;
          if (pn?.twilioAccountId) await prisma.twilioAccount.update({ where: { id: pn.twilioAccountId }, data: { transcriptionConfigId } });
        }
      } catch (err) {
        return reply.code(502).send({ error: "twilio provisioning failed: " + String((err as Error).message) });
      }
    }

    const agent = await prisma.agent.create({
      data: {
        userId: req.userId!,
        name,
        direction,
        clientNumber,
        systemPrompt,
        greeting,
        voice,
        llmMode,
        llmGatewayModelId: llmMode === "gateway" ? llmGatewayModelId : null,
        externalLlmModelId: llmMode === "custom" ? externalLlmModelId : null,
        defaultNumberId: resolvedDefaultNumberId,
        reserveNumberId,
        maxConcurrentCalls,
        fallbackStrategy,
        callRecord: resolved.callRecord,
        callTranscript: resolved.callTranscript,
        recordingConfigId,
        transcriptionConfigId,
        maxDurationSeconds,
        status: "draft",
      },
    });
    return { agent, autoEnabled: resolved.autoEnabled, autoDisabled: resolved.autoDisabled };
  });

  app.put("/api/agents/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.agent.findFirst({ where: { id, userId: req.userId! } });
    if (!existing) return reply.code(404).send({ error: "not found" });

    const b = req.body as Record<string, unknown>;
    // allow partial updates — reuse validation but optional
    const updates: Record<string, unknown> = {};
    const mediaAuto = { autoEnabled: [] as string[], autoDisabled: [] as string[] };

    if (b.name !== undefined) {
      const v = String(b.name).trim();
      if (!v) return reply.code(400).send({ error: "name empty" });
      updates.name = v;
    }
    if (b.systemPrompt !== undefined) {
      const v = String(b.systemPrompt).trim();
      if (!v) return reply.code(400).send({ error: "systemPrompt empty" });
      updates.systemPrompt = v;
    }
    if (b.greeting !== undefined) {
      const v = String(b.greeting).trim();
      if (!v) return reply.code(400).send({ error: "greeting empty" });
      updates.greeting = v;
    }
    if (b.voice !== undefined) {
      const v = String(b.voice).trim();
      if (!VOICES.has(v)) return reply.code(400).send({ error: "voice invalid" });
      updates.voice = v;
    }
    if (b.llmMode !== undefined) {
      const v = String(b.llmMode).trim();
      if (!LLM_MODES.has(v)) return reply.code(400).send({ error: "llmMode invalid" });
      updates.llmMode = v;
      // clear dependent fields if mode changed
      if (v === "managed") { updates.llmGatewayModelId = null; updates.externalLlmModelId = null; }
      if (v === "gateway") {
        const gid = b.llmGatewayModelId ? String(b.llmGatewayModelId).trim() : null;
        if (!gid) return reply.code(400).send({ error: "llmGatewayModelId required" });
        if (!(await isGatewayModelAllowed(gid))) {
          return reply.code(400).send({ error: `unknown gateway model ${gid}`, code: "unknown_gateway_model" });
        }
        updates.llmGatewayModelId = gid;
        updates.externalLlmModelId = null;
      }
      if (v === "custom") {
        const eid = b.externalLlmModelId ? String(b.externalLlmModelId).trim() : null;
        if (!eid) return reply.code(400).send({ error: "externalLlmModelId required" });
        const ex = await prisma.externalLlmModel.findFirst({ where: { id: eid, userId: req.userId! } });
        if (!ex) return reply.code(400).send({ error: "external model not found" });
        updates.externalLlmModelId = eid;
        updates.llmGatewayModelId = null;
      }
    } else {
      // mode not changed but sub-fields might be updated
      if (b.llmGatewayModelId !== undefined && existing.llmMode === "gateway") {
        const gid = String(b.llmGatewayModelId).trim() || null;
        if (gid && !(await isGatewayModelAllowed(gid))) {
          return reply.code(400).send({ error: `unknown gateway model ${gid}`, code: "unknown_gateway_model" });
        }
        updates.llmGatewayModelId = gid;
      }
      if (b.externalLlmModelId !== undefined && existing.llmMode === "custom") {
        const eid = String(b.externalLlmModelId).trim() || null;
        if (eid) {
          const ex = await prisma.externalLlmModel.findFirst({ where: { id: eid, userId: req.userId! } });
          if (!ex) return reply.code(400).send({ error: "external model not found" });
        }
        updates.externalLlmModelId = eid;
      }
    }
    if (b.defaultNumberId !== undefined) {
      const v = b.defaultNumberId ? String(b.defaultNumberId).trim() : null;
      if (v) {
        const pn = await prisma.phoneNumber.findFirst({ where: { id: v, userId: req.userId! } });
        if (!pn) return reply.code(400).send({ error: "defaultNumber not found" });
      }
      updates.defaultNumberId = v;
    }
    if (b.reserveNumberId !== undefined) {
      const v = b.reserveNumberId ? String(b.reserveNumberId).trim() : null;
      if (v) {
        const pn = await prisma.phoneNumber.findFirst({ where: { id: v, userId: req.userId! } });
        if (!pn) return reply.code(400).send({ error: "reserveNumber not found" });
      }
      updates.reserveNumberId = v;
    }
    if (b.maxConcurrentCalls !== undefined) {
      const v = Number(b.maxConcurrentCalls);
      if (!Number.isInteger(v) || v < 1 || v > 10) return reply.code(400).send({ error: "maxConcurrentCalls 1-10" });
      updates.maxConcurrentCalls = v;
    }
    if (b.fallbackStrategy !== undefined) {
      const v = String(b.fallbackStrategy).trim();
      if (!FALLBACKS.has(v)) return reply.code(400).send({ error: "fallbackStrategy invalid" });
      updates.fallbackStrategy = v;
    }
    if (b.direction !== undefined) {
      const v = String(b.direction).trim();
      if (!DIRECTIONS.has(v)) return reply.code(400).send({ error: "direction must be inbound or outbound" });
      updates.direction = v;
    }
    if (b.clientNumber !== undefined) {
      const s = b.clientNumber === null ? "" : String(b.clientNumber).trim();
      if (!s) updates.clientNumber = null;
      else {
        try { updates.clientNumber = normalizeE164(s); } catch (e) {
          const err = e as ValidationError;
          return reply.code(400).send({ error: err.message, code: err.code });
        }
      }
    }
    if (b.defaultNumber !== undefined) {
      const raw = b.defaultNumber === null ? "" : String(b.defaultNumber).trim();
      if (raw) {
        try { updates.defaultNumberId = await resolveClientTwilioNumber(req.userId!, raw); }
        catch (e) { return reply.code(400).send({ error: (e as Error).message, code: "invalid_default_number" }); }
      } else if (b.defaultNumberId === undefined) {
        updates.defaultNumberId = null;
      }
    }
    const nextClientNumber = b.clientNumber !== undefined
      ? (updates.clientNumber as string | null)
      : existing.clientNumber;
    const nextDefaultNumberId = b.defaultNumber !== undefined || b.defaultNumberId !== undefined
      ? (updates.defaultNumberId as string | null)
      : existing.defaultNumberId;
    await syncAgentNumberSources(req.userId!, nextDefaultNumberId, nextClientNumber);

    if (b.callRecord !== undefined || b.callTranscript !== undefined || b.defaultNumberId !== undefined || b.defaultNumber !== undefined) {
      const requested = {
        callRecord: b.callRecord !== undefined ? Boolean(b.callRecord) : existing.callRecord,
        callTranscript: b.callTranscript !== undefined ? Boolean(b.callTranscript) : existing.callTranscript,
      };
      const resolved = resolveMediaFlags(
        { callRecord: existing.callRecord, callTranscript: existing.callTranscript },
        requested,
      );
      if (resolved.callRecord || resolved.callTranscript) {
        const numId = b.defaultNumberId !== undefined || b.defaultNumber !== undefined
          ? (updates.defaultNumberId as string | null)
          : (existing.defaultNumberId as string | null);
        if (!numId) return reply.code(409).send({ error: "defaultNumber required for recording/transcription", code: "default_number_required" });
        const pn = await prisma.phoneNumber.findFirst({ where: { id: numId, userId: req.userId! } });
        if (!pn) return reply.code(400).send({ error: "defaultNumber not found" });
        const creds = await resolveCredsForNumber(pn.id, config);
        if (!creds) return reply.code(409).send({ error: "twilio account required for recording/transcription", code: "twilio_account_missing" });
        try {
          if (resolved.callRecord) {
            updates.recordingConfigId = (await ensureRecordingConfig(creds.accountSid, creds.authToken, `${config.publicBaseUrl}/twilio/recording-callback`)).id;
            if (pn.twilioAccountId) await prisma.twilioAccount.update({ where: { id: pn.twilioAccountId }, data: { recordingConfigId: updates.recordingConfigId as string } });
          }
          if (resolved.callTranscript) {
            updates.transcriptionConfigId = (await ensureTranscriptionConfig(creds.accountSid, creds.authToken, `${config.publicBaseUrl}/twilio/transcript`)).id;
            if (pn.twilioAccountId) await prisma.twilioAccount.update({ where: { id: pn.twilioAccountId }, data: { transcriptionConfigId: updates.transcriptionConfigId as string } });
          }
        } catch (err) {
          return reply.code(502).send({ error: "twilio provisioning failed: " + String((err as Error).message) });
        }
      }
      updates.callRecord = resolved.callRecord;
      updates.callTranscript = resolved.callTranscript;
      mediaAuto.autoEnabled = resolved.autoEnabled;
      mediaAuto.autoDisabled = resolved.autoDisabled;
    }
    if (b.maxDurationSeconds !== undefined) {
      const v = Number(b.maxDurationSeconds);
      if (!Number.isInteger(v) || v < 60 || v > 10800) return reply.code(400).send({ error: "maxDurationSeconds 60-10800" });
      updates.maxDurationSeconds = v;
    }
    if (b.status !== undefined) {
      const v = String(b.status).trim();
      if (!["draft","active","archived"].includes(v)) return reply.code(400).send({ error: "status invalid" });
      updates.status = v;
    }

    let updated = await prisma.agent.update({ where: { id }, data: updates });

    // ponytail: any edit on a published agent syncs the remote config (remoteSyncNeeded).
    // The stored agent only holds prompt/voice/llm/tools — local-only fields make the
    // sync PUT a harmless no-op that also refreshes publishedConfig.
    if (existing.assemblyAgentId) {
      if (remoteSyncNeeded(updates)) {
        const fresh = await prisma.agent.findUnique({ where: { id }, include: { externalLlmModel: true, defaultNumber: true, reserveNumber: true } });
        if (fresh) {
          const llm = buildLlm(fresh as never, fresh.externalLlmModel as never, config);
          try {
            // self-healing: stale assemblyAgentId (404) -> recreate remotely, persist new id
            const ensured = await ensureRemoteAgent(config, existing.assemblyAgentId, {
              name: fresh.name,
              systemPrompt: fresh.systemPrompt,
              greeting: fresh.greeting,
              voice: fresh.voice,
              llm,
              tools: [END_CALL_TOOL],
            }, undefined, { log: req.log });
            // store snapshot without api_key
            const snapshot = {
              name: fresh.name,
              system_prompt: fresh.systemPrompt,
              greeting: fresh.greeting,
              voice: fresh.voice,
              llm: llm.map((e) => ({ base_url: e.base_url, model: e.model })),
              input: { format: { encoding: "audio/pcmu" } },
              output: { format: { encoding: "audio/pcmu" } },
              defaultNumber: fresh.defaultNumber?.phoneNumber ?? null,
              reserveNumber: fresh.reserveNumber?.phoneNumber ?? null,
              maxConcurrentCalls: fresh.maxConcurrentCalls,
              fallbackStrategy: fresh.fallbackStrategy,
              callRecord: fresh.callRecord,
              callTranscript: fresh.callTranscript,
              maxDurationSeconds: fresh.maxDurationSeconds,
              assemblyAgentId: ensured.id,
              updatedAt: new Date().toISOString(),
            };
            const patch: Record<string, unknown> = { publishedConfig: snapshot as never, publishedAt: new Date() };
            let note: string | undefined;
            if (ensured.recreated) {
              req.log.warn({ oldId: existing.assemblyAgentId, newId: ensured.id, host: config.aaiEndpointHost }, "aai agent recreated (GET 404 on this host)");
              patch.assemblyAgentId = ensured.id;
              note = `Remote agent was missing in AssemblyAI, re-created (new id ${ensured.id}).`;
            }
            await prisma.agent.update({ where: { id }, data: patch });
            // the patch landed after `updated` was read — re-read so the
            // response carries publishedConfig/publishedAt, not stale state.
            const synced = await prisma.agent.findUnique({ where: { id } });
            if (synced) updated = synced;
            if (note) return reply.code(200).send({ agent: updated, warning: note, ...mediaAuto });
          } catch (err) {
            req.log.warn(err, "sync to AssemblyAI failed on PUT");
            return reply.code(200).send({ agent: updated, warning: "DB updated but AssemblyAI sync failed: " + String((err as Error).message), ...mediaAuto });
          }
        }
      }
    }

    return { agent: updated, ...mediaAuto };
  });

  app.delete("/api/agents/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.agent.findFirst({ where: { id, userId: req.userId! } });
    if (!existing) return reply.code(404).send({ error: "not found" });
    const deleteRemote = (req.query as { deleteRemote?: string }).deleteRemote === "true";
    if (existing.assemblyAgentId && !deleteRemote) {
      return reply.code(409).send({
        error: "agent has a remote AssemblyAI agent; pass ?deleteRemote=true to delete it as well",
        code: "remote_delete_required",
      });
    }
    let remoteWarning: string | undefined;
    if (deleteRemote && existing.assemblyAgentId) {
      try {
        await deleteAssemblyAgent(config, existing.assemblyAgentId);
      } catch (e) {
        req.log.warn(`failed to delete AssemblyAI agent ${existing.assemblyAgentId}: ${(e as Error).message}`);
        remoteWarning = (e as Error).message;
      }
    }
    await prisma.agent.delete({ where: { id } });
    if (remoteWarning) return reply.code(207).send({ ok: true, warning: "local deleted; remote delete failed", remoteError: remoteWarning });
    return { ok: true };
  });

  // Publish -> create or update AssemblyAI stored agent, bind numbers
  app.post("/api/agents/:id/publish", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = await prisma.agent.findUnique({ where: { id }, include: { externalLlmModel: true } });
    if (!agent || agent.userId !== req.userId) return reply.code(404).send({ error: "not found" });
    if (!config.assemblyAiApiKey) return reply.code(400).send({ error: "ASSEMBLYAI_API_KEY not configured on server" });

    try {
      const llm = buildLlm(agent as never, agent.externalLlmModel as never, config);

      // build snapshot without api_key for DB
      const defaultPn = agent.defaultNumberId ? await prisma.phoneNumber.findUnique({ where: { id: agent.defaultNumberId } }) : null;
      const reservePn = agent.reserveNumberId ? await prisma.phoneNumber.findUnique({ where: { id: agent.reserveNumberId } }) : null;
      const snapshot = {
        name: agent.name,
        system_prompt: agent.systemPrompt,
        greeting: agent.greeting,
        voice: agent.voice,
        llm: llm.map((e) => ({ base_url: e.base_url, model: e.model })),
        input: { format: { encoding: "audio/pcmu" } },
        output: { format: { encoding: "audio/pcmu" } },
        defaultNumber: defaultPn?.phoneNumber ?? null,
        reserveNumber: reservePn?.phoneNumber ?? null,
        maxConcurrentCalls: agent.maxConcurrentCalls,
        fallbackStrategy: agent.fallbackStrategy,
        callRecord: agent.callRecord,
        callTranscript: agent.callTranscript,
        maxDurationSeconds: agent.maxDurationSeconds,
        publishedAt: new Date().toISOString(),
      };
      if (!agent.assemblyAgentId) {
        const { id: aaiId } = await createAssemblyAgent(config, {
          name: agent.name,
          systemPrompt: agent.systemPrompt,
          greeting: agent.greeting,
          voice: agent.voice,
          llm,
          tools: [END_CALL_TOOL],
        }, { log: req.log });
        const updated = await prisma.agent.update({ where: { id }, data: { assemblyAgentId: aaiId, status: "active", publishedConfig: { ...snapshot, assemblyAgentId: aaiId } as never, publishedAt: new Date() } });
        return { agent: updated, assemblyAgentId: aaiId };
      } else {
        // self-healing: stale assemblyAgentId (404) -> recreate remotely, persist new id
        const ensured = await ensureRemoteAgent(config, agent.assemblyAgentId, {
          name: agent.name,
          systemPrompt: agent.systemPrompt,
          greeting: agent.greeting,
          voice: agent.voice,
          llm,
          tools: [END_CALL_TOOL],
        }, undefined, { log: req.log });
        const updated = await prisma.agent.update({ where: { id }, data: buildPublishUpdate(snapshot, ensured) });
        return { agent: updated, assemblyAgentId: ensured.id };
      }
    } catch (err) {
      req.log.error(err, "publish failed");
      return reply.code(502).send({ error: String((err as Error).message) });
    }
  });
};
