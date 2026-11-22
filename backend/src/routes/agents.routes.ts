import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { deleteAssemblyAgent } from "../assemblyai/client.js";
import { verifyGatewayLlmAccess } from "../voice/llm/verify.js";
import { isAllowedGatewayModelId } from "../assemblyai/gatewayModels.js";
import { ensureRecordingConfig, ensureTranscriptionConfig, resolveMediaFlags } from "../twilio/voiceConfigs.js";
import { resolveCredsForNumber } from "../twilio/resolveCreds.js";
import { resolveClientTwilioNumber, syncAgentNumberSources } from "../agents/numberSources.js";
import { normalizeE164, type ValidationError } from "../validators/twilio.js";
import { TTS_MODELS, defaultVoice, isAaiTtsLanguage, isTtsProvider, normalizeVoice, type TtsProvider } from "../voice/catalog.js";
import { greetingLanguage, ttsLanguageFor, ttsVoiceFor } from "../voice/language.js";
import { buildLlm, DEFAULT_GATEWAY_MODEL, providerFor } from "../voice/llm/resolve.js";
import { ttsCandidates } from "../voice/tts/router.js";
import { verifyTtsAccess } from "../voice/tts/verify.js";
import { agentVoiceEngine } from "../voice/engine.js";

const FALLBACKS = new Set(["forward","agent_pool","queue","voicemail"]);
const DIRECTIONS = new Set(["inbound","outbound"]);
const LLM_MODES = new Set(["gateway","custom"]);

function parseLanguageCodes(raw: unknown): { codes: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "languageCodes must be an array" };
  const codes = [...new Set(raw.map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
  if (codes.length > 10) return { error: "languageCodes max 10" };
  if (codes.some((c) => !/^[a-z]{2}$/.test(c))) return { error: "languageCodes must be ISO 639-1 (e.g. en, it)" };
  return { codes };
}

function parseKeyterms(raw: unknown): { keyterms: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "keyterms must be an array" };
  const keyterms = [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))];
  if (keyterms.length > 100) return { error: "keyterms max 100" };
  if (keyterms.some((t) => t.length > 50)) return { error: "each keyterm max 50 chars" };
  return { keyterms };
}

function parseFallbackModelIds(
  raw: unknown,
  primaryModelId: string,
  llmMode: string,
): { ids: string[] } | { error: string } {
  // Gateway-only feature: a custom provider must never receive fallbacks.
  if (llmMode !== "gateway" || raw === undefined || raw === null) return { ids: [] };
  if (!Array.isArray(raw)) return { error: "fallbackModelIds must be an array" };
  const ids = [...new Set(raw.map((v) => String(v).trim()).filter(Boolean))];
  if (ids.length > 2) return { error: "fallbackModelIds max 2" };
  const unknown = ids.find((id) => !isAllowedGatewayModelId(id));
  if (unknown) return { error: `unknown gateway fallback model ${unknown}` };
  if (ids.includes(primaryModelId)) return { error: "fallback model must differ from the primary model" };
  return { ids };
}

function aaiLanguageWarnings(provider: TtsProvider, codes: string[]): string[] {
  if (provider !== "assemblyai") return [];
  const unsupported = codes.filter((c) => !isAaiTtsLanguage(c));
  return unsupported.length
    ? [`AssemblyAI TTS-1 supports en/es/de/fr/it/pt only; ${unsupported.join(", ")} will fall back to Gemini (if configured) or English.`]
    : [];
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

// Publish snapshot is local-only now: publishing no longer touches AssemblyAI.
export const agentsRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  app.get("/api/agents", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const list = await prisma.agent.findMany({
      where: { userId: req.userId! },
      orderBy: { createdAt: "desc" },
      include: { defaultNumber: true, reserveNumber: true, ttsConfig: true, externalLlmModel: { select: { id: true, name: true, modelId: true } } },
    });
    return { agents: list };
  });

  app.get("/api/agents/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = await prisma.agent.findFirst({ where: { id, userId: req.userId! }, include: { defaultNumber: true, reserveNumber: true, ttsConfig: true, externalLlmModel: { select: { id: true, name: true, modelId: true, baseUrl: true } } } });
    if (!agent) return reply.code(404).send({ error: "not found" });
    return { agent };
  });

  app.post("/api/agents", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const b = req.body as Record<string, unknown>;
    const name = String(b.name ?? "").trim();
    const systemPrompt = String(b.systemPrompt ?? "").trim();
    const greeting = String(b.greeting ?? "").trim();
    const voiceRaw = b.voice === undefined || b.voice === null || String(b.voice).trim() === "" ? null : String(b.voice).trim();
    const llmMode = String(b.llmMode ?? "gateway").trim();
    const llmGatewayModelId = llmMode === "gateway"
      ? (b.llmGatewayModelId ? String(b.llmGatewayModelId).trim() : DEFAULT_GATEWAY_MODEL)
      : null;
    const externalLlmModelId = b.externalLlmModelId ? String(b.externalLlmModelId).trim() : null;
    const ttsConfigId = b.ttsConfigId ? String(b.ttsConfigId).trim() : null;
    const langParse = b.languageCodes !== undefined ? parseLanguageCodes(b.languageCodes) : { codes: [] as string[] };
    const keytermsParse = b.keyterms !== undefined ? parseKeyterms(b.keyterms) : { keyterms: [] as string[] };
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
    const fallbacksParse = parseFallbackModelIds(b.fallbackModelIds, llmGatewayModelId ?? DEFAULT_GATEWAY_MODEL, llmMode);
    const circuitBreaker = llmMode === "gateway" && !("error" in fallbacksParse) && fallbacksParse.ids.length > 0
      ? Boolean(b.circuitBreaker)
      : false;

    if (!name) return reply.code(400).send({ error: "name required" });
    if (!systemPrompt) return reply.code(400).send({ error: "systemPrompt required" });
    if (!greeting) return reply.code(400).send({ error: "greeting required" });
    if (!LLM_MODES.has(llmMode)) return reply.code(400).send({ error: "llmMode invalid" });
    if (llmMode === "gateway" && llmGatewayModelId && !(await isGatewayModelAllowed(llmGatewayModelId))) {
      return reply.code(400).send({ error: `unknown gateway model ${llmGatewayModelId}`, code: "unknown_gateway_model" });
    }
    if (llmMode === "custom") {
      if (!externalLlmModelId) return reply.code(400).send({ error: "externalLlmModelId required for custom" });
      const ex = await prisma.externalLlmModel.findFirst({ where: { id: externalLlmModelId, userId: req.userId! } });
      if (!ex) return reply.code(400).send({ error: "externalLlmModel not found" });
    }
    if ("error" in langParse) return reply.code(400).send({ error: langParse.error });
    if ("error" in keytermsParse) return reply.code(400).send({ error: keytermsParse.error });
    if ("error" in fallbacksParse) return reply.code(400).send({ error: fallbacksParse.error });
    const ttsConfig = ttsConfigId ? await prisma.ttsConfig.findUnique({ where: { id: ttsConfigId } }) : null;
    if (ttsConfigId && !ttsConfig) return reply.code(400).send({ error: "ttsConfig not found" });
    const provider = providerFor(ttsConfig);
    const voice = voiceRaw === null ? null : normalizeVoice(provider, voiceRaw);
    if (voiceRaw !== null && voice === null) {
      return reply.code(400).send({ error: `voice "${voiceRaw}" is not available for ${provider} TTS` });
    }
    const warnings = aaiLanguageWarnings(provider, langParse.codes);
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
        fallbackModelIds: fallbacksParse.ids,
        circuitBreaker,
        externalLlmModelId: llmMode === "custom" ? externalLlmModelId : null,
        ttsConfigId,
        languageCodes: langParse.codes,
        keyterms: keytermsParse.keyterms,
        defaultNumberId: resolvedDefaultNumberId,
        reserveNumberId,
        maxConcurrentCalls,
        fallbackStrategy,
        callRecord: resolved.callRecord,
        callTranscript: resolved.callTranscript,
        recordingConfigId,
        transcriptionConfigId,
        maxDurationSeconds,
        // New agents run on our cascade; legacy rows keep serving through AssemblyAI.
        voiceEngine: "byo",
        status: "draft",
      },
    });
    return { agent, autoEnabled: resolved.autoEnabled, autoDisabled: resolved.autoDisabled, warnings };
  });

  app.put("/api/agents/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.agent.findFirst({ where: { id, userId: req.userId! }, include: { ttsConfig: true } });
    if (!existing) return reply.code(404).send({ error: "not found" });

    const b = req.body as Record<string, unknown>;
    if (b.status !== undefined && String(b.status).trim() === "active") {
      return reply.code(400).send({ error: "Use Activate to make an agent active", code: "use_activate" });
    }
    // allow partial updates — reuse validation but optional
    const updates: Record<string, unknown> = {};
    const mediaAuto = { autoEnabled: [] as string[], autoDisabled: [] as string[] };
    const warnings: string[] = [];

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
    let targetProvider: TtsProvider = providerFor((existing as { ttsConfig?: { provider: string } | null }).ttsConfig);
    if (b.ttsConfigId !== undefined) {
      const tid = b.ttsConfigId ? String(b.ttsConfigId).trim() : null;
      if (tid) {
        const row = await prisma.ttsConfig.findUnique({ where: { id: tid } });
        if (!row) return reply.code(400).send({ error: "ttsConfig not found" });
        updates.ttsConfigId = tid;
        targetProvider = providerFor(row);
      } else {
        updates.ttsConfigId = null;
        targetProvider = "assemblyai";
      }
    }
    if (b.voice !== undefined) {
      const raw = b.voice === null || String(b.voice).trim() === "" ? null : String(b.voice).trim();
      const v = raw === null ? null : normalizeVoice(targetProvider, raw);
      if (raw !== null && v === null) {
        return reply.code(400).send({ error: `voice "${raw}" is not available for ${targetProvider} TTS` });
      }
      updates.voice = v;
    } else if (updates.ttsConfigId !== undefined) {
      const currentVoice = (existing as { voice?: string | null }).voice ?? null;
      if (currentVoice && !normalizeVoice(targetProvider, currentVoice)) {
        updates.voice = null;
        warnings.push(`Voice "${currentVoice}" is not available for ${targetProvider} TTS — reset to Auto.`);
      }
    }
    if (b.languageCodes !== undefined) {
      const parsed = parseLanguageCodes(b.languageCodes);
      if ("error" in parsed) return reply.code(400).send({ error: parsed.error });
      updates.languageCodes = parsed.codes;
      warnings.push(...aaiLanguageWarnings(targetProvider, parsed.codes));
    }
    if (b.keyterms !== undefined) {
      const parsed = parseKeyterms(b.keyterms);
      if ("error" in parsed) return reply.code(400).send({ error: parsed.error });
      updates.keyterms = parsed.keyterms;
    }
    if (b.llmMode !== undefined) {
      const v = String(b.llmMode).trim();
      if (!LLM_MODES.has(v)) return reply.code(400).send({ error: "llmMode invalid" });
      updates.llmMode = v;
      // clear dependent fields if mode changed
      if (v === "gateway") {
        const gid = b.llmGatewayModelId ? String(b.llmGatewayModelId).trim() : DEFAULT_GATEWAY_MODEL;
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

    // Fallbacks follow the effective mode/primary after this update — a changed
    // primary can invalidate a previously valid fallback.
    const effectiveLlmMode = (updates.llmMode as string | undefined) ?? existing.llmMode;
    // An explicitly empty model id is stored as null, which buildLlm resolves to
    // the default — validate fallbacks against the same effective primary.
    const updatedPrimary = updates.llmGatewayModelId as string | null | undefined;
    const effectivePrimary = effectiveLlmMode === "gateway"
      ? (updatedPrimary !== undefined
          ? (updatedPrimary ?? DEFAULT_GATEWAY_MODEL)
          : (existing.llmGatewayModelId ?? DEFAULT_GATEWAY_MODEL))
      : "";
    const rawFallbacks = b.fallbackModelIds !== undefined ? b.fallbackModelIds : (existing.fallbackModelIds ?? []);
    const fallbacksParse = parseFallbackModelIds(rawFallbacks, effectivePrimary, effectiveLlmMode);
    if ("error" in fallbacksParse) return reply.code(400).send({ error: fallbacksParse.error });
    updates.fallbackModelIds = fallbacksParse.ids;
    updates.circuitBreaker = effectiveLlmMode === "gateway" && fallbacksParse.ids.length > 0
      ? Boolean(b.circuitBreaker ?? existing.circuitBreaker)
      : false;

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
      if (!["draft","archived"].includes(v)) return reply.code(400).send({ error: "status invalid" });
      updates.status = v;
    } else if (existing.status === "active") {
      // Any edit invalidates the activation checks. Publish/Activate probes the
      // updated LLM/runtime configuration before calls can use it again.
      updates.status = "draft";
    }

    const updated = await prisma.agent.update({ where: { id }, data: updates });
    return { agent: updated, ...mediaAuto, warnings };
  });

  app.delete("/api/agents/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.agent.findFirst({ where: { id, userId: req.userId! } });
    if (!existing) return reply.code(404).send({ error: "not found" });

    // Local row is the source of truth from now on; a legacy remote agent is
    // cleaned up best-effort only when explicitly asked.
    let remoteWarning: string | undefined;
    const deleteRemote = (req.query as { deleteRemote?: string }).deleteRemote === "true";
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

  // Publish = local validation + activation. The cascade runs in our backend,
  // so the only remote dependency left is the LLM itself (probed here).
  app.post("/api/agents/:id/publish", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const agent = await prisma.agent.findUnique({
      where: { id },
      include: { externalLlmModel: true, ttsConfig: true, defaultNumber: true, reserveNumber: true },
    });
    if (!agent || agent.userId !== req.userId) return reply.code(404).send({ error: "not found" });

    const llm = buildLlm(agent, agent.externalLlmModel, config);
    if (!llm) return reply.code(400).send({ error: "agent has no usable LLM configuration" });

    const languages = parseLanguageCodes(agent.languageCodes);
    if ("error" in languages) return reply.code(400).send({ error: languages.error });
    const keyterms = parseKeyterms(agent.keyterms);
    if ("error" in keyterms) return reply.code(400).send({ error: keyterms.error });
    if (agent.ttsConfig && (
      !isTtsProvider(agent.ttsConfig.provider) ||
      !TTS_MODELS[agent.ttsConfig.provider as TtsProvider]?.includes(agent.ttsConfig.modelId)
    )) {
      return reply.code(400).send({ error: "Stored TTS configuration is invalid", code: "invalid_tts_config" });
    }
    const provider = providerFor(agent.ttsConfig);
    const voice = agent.voice ? normalizeVoice(provider, agent.voice) : null;
    if (agent.voice && !voice) {
      return reply.code(400).send({ error: `voice "${agent.voice}" is not available for ${provider} TTS` });
    }

    // "Active" must mean "will answer calls": refuse when the engine that would
    // serve this agent cannot run it. Legacy needs its remote deployment; byo
    // needs the platform keys for STT/TTS (and Gemini TTS for the custom voice).
    const engine = agentVoiceEngine(config, agent);
    if (engine === "legacy" && !agent.assemblyAgentId) {
      return reply.code(409).send({
        error: "This agent has no AssemblyAI deployment, and the server runs VOICE_ENGINE=legacy. Set VOICE_ENGINE=byo to activate agents on the local cascade.",
        code: "voice_runtime_unavailable",
      });
    }
    if (engine === "legacy") {
      return reply.code(409).send({
        error: "Activate does not deploy or update AssemblyAI Voice Agents. Migrate this agent to the BYO runtime before activating changes.",
        code: "legacy_publish_disabled",
      });
    }
    if (engine === "byo" && !config.assemblyAiApiKey) {
      return reply.code(409).send({ error: "ASSEMBLYAI_API_KEY is not configured on the server", code: "voice_runtime_unavailable" });
    }
    if (engine === "byo" && provider === "gemini" && !config.geminiPlatformApiKey) {
      return reply.code(409).send({ error: "GEMINI_PLATFORM_API is not configured on the server", code: "voice_runtime_unavailable" });
    }

    // Probe the primary and every fallback: a fallback the account cannot use
    // would only fail mid-call, after the primary had already gone mute.
    const probeEntries = [
      { base_url: llm.base_url, model: llm.model, api_key: llm.api_key },
      ...llm.fallbackModelIds.map((model) => ({ base_url: llm.base_url, model, api_key: llm.api_key })),
    ];
    try {
      await verifyGatewayLlmAccess(probeEntries);
    } catch (err) {
      req.log.warn(err, "publish probe failed");
      return reply.code(502).send({ error: String((err as Error).message) });
    }

    // Probe the TTS the runtime would actually open: same provider, voice and
    // language. Without this, a rejected provider only hangs up on a real call.
    const probeCode = greetingLanguage(agent.languageCodes);
    const modelId = agent.ttsConfig?.modelId ?? TTS_MODELS[provider][0];
    const probes = [{
      provider,
      modelId,
      voice: voice ?? defaultVoice(provider, probeCode),
      language: ttsLanguageFor(provider, probeCode).language,
    }];
    // The runtime opens ttsCandidates()[0], which can be a different provider
    // (AAI config + Russian + Gemini key opens Gemini). Probe that route too —
    // but not the optional fallbacks behind it.
    const initial = ttsCandidates({
      provider,
      modelId,
      language: probeCode,
      geminiAvailable: Boolean(config.geminiPlatformApiKey),
    })[0];
    if (initial && initial.provider !== provider) {
      probes.push({
        provider: initial.provider,
        modelId: initial.modelId,
        voice: ttsVoiceFor(initial.provider, agent.voice, initial.language),
        language: ttsLanguageFor(initial.provider, initial.language).language,
      });
    }
    try {
      for (const target of probes) {
        await verifyTtsAccess({
          provider: target.provider,
          modelId: target.modelId,
          voice: target.voice,
          language: target.language,
          apiKey: target.provider === "gemini" ? config.geminiPlatformApiKey : config.assemblyAiApiKey,
          aaiHost: config.aaiTtsHost,
        });
      }
    } catch (err) {
      req.log.warn(err, "publish TTS probe failed");
      return reply.code(400).send({ error: String((err as Error).message) });
    }

    // Snapshot without api_key — it is served back to the client as publishedConfig.
    const snapshot = {
      name: agent.name,
      system_prompt: agent.systemPrompt,
      greeting: agent.greeting,
      voice,
      voiceEngine: agent.voiceEngine,
      tts: { provider, modelId: agent.ttsConfig?.modelId ?? "assemblyai-tts-1" },
      llm: {
        base_url: llm.base_url,
        model: llm.model,
        mode: agent.llmMode,
        fallbackModelIds: llm.fallbackModelIds,
        circuitBreaker: llm.circuitBreaker,
      },
      languageCodes: agent.languageCodes,
      keyterms: agent.keyterms,
      defaultNumber: agent.defaultNumber?.phoneNumber ?? null,
      reserveNumber: agent.reserveNumber?.phoneNumber ?? null,
      maxConcurrentCalls: agent.maxConcurrentCalls,
      fallbackStrategy: agent.fallbackStrategy,
      callRecord: agent.callRecord,
      callTranscript: agent.callTranscript,
      maxDurationSeconds: agent.maxDurationSeconds,
      publishedAt: new Date().toISOString(),
    };
    const updated = await prisma.agent.update({
      where: { id },
      data: { status: "active", publishedConfig: snapshot as never, publishedAt: new Date() },
    });
    return { agent: updated, warnings: aaiLanguageWarnings(provider, agent.languageCodes) };
  });
};
