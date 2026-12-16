import type { FastifyPluginAsync } from "fastify";
import { Prisma } from "@prisma/client";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { parseDirectionParam, type DirectionFilter } from "../twilio/callDetails.js";
import { deleteTwilioRecording, fetchRecordingMedia, hangupTwilioCall, mapRecordingProxyError } from "../twilio/client.js";
import { buildMediaStreamTwiml, twimlResponse } from "../twilio/twiml.js";
export { buildMediaStreamTwiml } from "../twilio/twiml.js";
import { twilioWebhooksRoutes, twilioHits } from "./twilioWebhooks.routes.js";
import { callsRoutes } from "./calls.routes.js";
import { backfillCallCost } from "../twilio/callBackfill.js";
import { resolveCredsForCall } from "../twilio/resolveCreds.js";
import { buildLlm, providerFor } from "../voice/llm/resolve.js";
import { executeCrmTool } from "../crm/agent/tools/executor.js";
import type { CrmToolName } from "../crm/agent/tools/registry.js";
import { recordActivity } from "../crm/services/activity.js";
import { createByoBridge } from "../voice/byoBridge.js";
import type { TtsVoiceMap } from "../voice/tts/shared/contract.js";
import { createMediaStreamToken, verifyMediaStreamToken } from "../voice/mediaToken.js";

// Prisma Json `ttsVoices` -> per-pipeline voice map; read-only, junk ignored.
function ttsVoiceMap(raw: unknown): TtsVoiceMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: TtsVoiceMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === null) out[k] = null;
    else if (typeof v === "string") out[k] = v;
  }
  return out;
}

// Agent runtime (bridgeAgentUsable, loadBridgeAgent) lives in voice/agentRuntime.ts.
// Cost backfill predicate and backfillCallCost live in twilio/callBackfill.ts.
// Both are re-exported below for backward-compatible direct imports in tests.
import { bridgeAgentUsable, loadBridgeAgent } from "../voice/agentRuntime.js";
export { bridgeAgentUsable, loadBridgeAgent };
export { shouldBackfillCost } from "../twilio/callBackfill.js";

export const twilioMediaRoutes: FastifyPluginAsync<{ config: Config }> = async (
  app,
  { config },
) => {
  await app.register(twilioWebhooksRoutes, { config });
  await app.register(callsRoutes, { config });

  if (config.nodeEnv !== "production") {
    app.get("/debug/twilio-hits", async () => {
      return { hits: twilioHits.slice(-20).reverse() };
    });
    app.get("/debug/calls", async (req) => {
      const all = await prisma.call.findMany({ orderBy: { createdAt: 'desc' }, take: 10 });
      return { calls: all };
    });
  }

  // WebSocket endpoint for Twilio Media Streams (bidirectional)
  // Fastify websocket plugin must be registered before this (in server.ts)
  app.get("/media-stream", { websocket: true }, (socket, req) => {
    // ids come via query (direct tests) or via Twilio `start`.customParameters
    // (Twilio strips query params from the Stream WS URL, keys lowercased).
    const url = new URL(req.url, `http://${req.headers.host}`);
    let callId = url.searchParams.get("callId") ?? "";
    let agentId = url.searchParams.get("agentId") ?? "";
    let mediaToken = url.searchParams.get("token") ?? "";
    app.log.info({ callId, agentId, path: url.pathname }, "media-stream WS incoming");

    let setupStarted = false;
    let authenticatedStart = false;
    const startAuthTimer = setTimeout(() => {
      if (authenticatedStart) return;
      app.log.warn("Twilio media stream did not authenticate in time");
      try { socket.close(1008, "authenticated start required"); } catch {}
    }, 5000);
    startAuthTimer.unref?.();
    let pendingStartInfo: { streamSid: string; callSid: string | null } | null = null;
    let pendingStop = false;
    const earlyMedia: string[] = [];
    let hookApi: {
      onStart: () => void;
      onMedia: (payload: string) => void;
      onStop: () => void;
      onClose: () => void;
      onMark?: (name: string) => void;
    } | null = null;

    // Demux attached immediately: Twilio carries the signed identity in
    // start.customParameters (query parameters on Stream URLs are unreliable).
    socket.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      const ev = String(msg.event ?? "");
      if (ev === "start") {
        void (async () => {
          const start = msg.start as { streamSid?: string; callSid?: string; customParameters?: Record<string, string> } | undefined;
          const cp = start?.customParameters ?? {};
          if (!callId) callId = String(cp.callid ?? cp.callId ?? "");
          if (!agentId) agentId = String(cp.agentid ?? cp.agentId ?? "");
          if (!mediaToken) mediaToken = String(cp.token ?? "");
          const startCallSid = String(start?.callSid ?? "");
          app.log.info({ callId, agentId, customParameterKeys: Object.keys(cp), streamSid: start?.streamSid ?? null, startCallSid }, "Twilio start");
          if (!callId || !agentId) {
            try { socket.close(1008, "missing callId/agentId"); } catch {}
            return;
          }
          if (!verifyMediaStreamToken(mediaToken, callId, agentId, config.sessionSecret)) {
            app.log.warn({ callId, agentId }, "Twilio media token rejected");
            try { socket.close(1008, "invalid media token"); } catch {}
            return;
          }
          authenticatedStart = true;
          clearTimeout(startAuthTimer);
          pendingStartInfo = { streamSid: String(start?.streamSid ?? ""), callSid: startCallSid || null };
          if (hookApi) hookApi.onStart();
          else void ensureSetup();
        })().catch((err) => app.log.error(err, "Twilio start handling failed"));
      } else if (ev === "media") {
        const media = msg.media as { payload?: string } | undefined;
        const payload = String(media?.payload ?? "");
        if (!payload) return;
        if (hookApi) hookApi.onMedia(payload);
        else if (earlyMedia.length < 50) earlyMedia.push(payload);
        else {
          app.log.warn({ callId, bufferedFrames: earlyMedia.length }, "media received before authenticated start");
          try { socket.close(1008, "start required before media"); } catch {}
        }
      } else if (ev === "stop") {
        app.log.info({ callId }, "Twilio stop");
        if (hookApi) hookApi.onStop();
        else pendingStop = true;
      } else if (ev === "mark") {
        const mark = msg.mark as { name?: string } | undefined;
        hookApi?.onMark?.(String(mark?.name ?? ""));
      }
    });

    socket.on("close", () => {
      clearTimeout(startAuthTimer);
      app.log.info({ callId }, "Twilio ws closed");
      if (hookApi) hookApi.onClose();
      else if (callId && authenticatedStart) {
        prisma.call.updateMany({ where: { id: callId, status: "in-progress" }, data: { status: "completed" } }).catch((e) => { app.log.warn({ callId, err: String(e) }, "call completion write failed"); });
      }
    });

    socket.on("error", (err) => {
      clearTimeout(startAuthTimer);
      app.log.error(err, "Twilio ws error");
      if (hookApi) hookApi.onClose();
    });

    async function ensureSetup() {
      if (setupStarted || !authenticatedStart || !callId || !agentId) return;
      setupStarted = true;
      try {
        await runBridge();
      } catch (err) {
        app.log.error(err, "media-stream setup failed");
        try { socket.close(); } catch {}
      }
    }

    type AgentWithVoice = NonNullable<Awaited<ReturnType<typeof prisma.agent.findUnique>>> & {
      ttsConfig: {
        id?: string;
        provider: string;
        modelId: string;
        params?: unknown;
        allowCrossProviderFallback?: boolean;
        fallbackPipelineId?: string | null;
      } | null;
      externalLlmModel: { baseUrl: string; modelId: string; apiKeyEnc: string } | null;
    };

    // Own cascade: Twilio media → STT 3.7 → LLM → AAI TTS/Gemini TTS → Twilio.
    async function runByoCascade(agent: AgentWithVoice) {
      const llm = buildLlm(agent, agent.externalLlmModel, config);
      if (!llm) {
        socket.close(1011, "agent has no usable LLM");
        return;
      }
      let streamSid = pendingStartInfo?.streamSid ?? "";
      const pendingAudio: string[] = [];
      let started = false;

      // TTS pipeline wiring: selected pipeline, per-pipeline params + voice,
      // cross-provider fallback resolution, platform keys.
      const provider = providerFor(agent.ttsConfig);
      const modelId = agent.ttsConfig?.modelId ?? "assemblyai-tts-1";
      const params = (agent.ttsConfig?.params && typeof agent.ttsConfig.params === "object" && !Array.isArray(agent.ttsConfig.params)
        ? agent.ttsConfig.params
        : {}) as Record<string, unknown>;
      const pipelineId = agent.ttsConfigId ?? "default";
      const ttsVoices = ttsVoiceMap(agent.ttsVoices);
      const allowCrossProviderFallback = agent.ttsConfig?.allowCrossProviderFallback ?? false;
      const fallbackPipelineId = allowCrossProviderFallback ? (agent.ttsConfig?.fallbackPipelineId ?? null) : null;
      let fallbackPipeline: {
        provider: ReturnType<typeof providerFor>;
        modelId: string;
        params: Record<string, unknown>;
        pipelineId: string;
        allowCrossProviderFallback: boolean;
        fallbackPipelineId: string | null;
      } | null = null;
      if (fallbackPipelineId && fallbackPipelineId !== pipelineId) {
        const fp = await prisma.ttsConfig.findUnique({ where: { id: fallbackPipelineId } });
        if (fp) {
          fallbackPipeline = {
            provider: providerFor(fp),
            modelId: fp.modelId,
            params: (fp.params && typeof fp.params === "object" && !Array.isArray(fp.params) ? fp.params : {}) as Record<string, unknown>,
            pipelineId: fp.id,
            allowCrossProviderFallback,
            fallbackPipelineId: null,
          };
        }
      }

      const bridge = createByoBridge({
        agent: {
          name: agent.name,
          systemPrompt: agent.systemPrompt,
          greeting: agent.greeting,
          languageCodes: agent.languageCodes,
          keyterms: agent.keyterms,
          agentId: agent.id,
          businessId: agent.businessId ?? null,
          maxDurationSeconds: agent.maxDurationSeconds,
          ttsVoices,
          ttsConfigId: agent.ttsConfigId ?? null,
          ttsConfig: agent.ttsConfig
            ? {
                allowCrossProviderFallback,
                fallbackPipelineId,
              }
            : null,
        },
        callId,
        executeCrmTool: (ctx, call) => executeCrmTool(ctx, { tool: call.tool as CrmToolName, input: call.input }),
        log: app.log,
        sender: {
          media(b64) {
            if (!streamSid) {
              if (pendingAudio.length < 50) pendingAudio.push(b64);
              return;
            }
            socket.send(JSON.stringify({ event: "media", streamSid, media: { payload: b64 } }));
          },
          clear() {
            if (streamSid) socket.send(JSON.stringify({ event: "clear", streamSid }));
          },
          mark(name) {
            if (streamSid) socket.send(JSON.stringify({ event: "mark", streamSid, mark: { name } }));
          },
        },
        config: {
          aaiStreamingHost: config.aaiStreamingHost,
          aaiTtsHost: config.aaiTtsHost,
          aaiSttMode: config.aaiSttMode,
          aaiVoiceFocus: config.aaiVoiceFocus,
          assemblyAiApiKey: config.assemblyAiApiKey,
          geminiPlatformApiKey: config.geminiPlatformApiKey,
          geminiPlatformApiKeyJson: config.geminiPlatformApiKeyJson,
        },
        llm,
        provider,
        modelId,
        params,
        pipelineId,
        allowCrossProviderFallback,
        fallbackPipelineId,
        fallbackPipeline,
        onEnd(reason) {
          void (async () => {
            try {
              const row = await prisma.call.findUnique({ where: { id: callId } });
              const creds = await resolveCredsForCall(callId, config);
              if (row?.twilioCallSid && creds) {
                await hangupTwilioCall(config, creds.accountSid, creds.authToken, row.twilioCallSid);
              }
            } catch (e) {
              app.log.warn({ callId, reason, err: String(e) }, "byo PSTN hangup failed");
            }
          })();
          void (async () => {
            try {
              const updated = await prisma.call.updateMany({
                where: { id: callId, status: "in-progress" }, data: { status: "completed" },
              });
              if (updated.count > 0 && agent.businessId) {
                await recordActivity({
                  businessId: agent.businessId, eventType: "call",
                  actorType: "agent", actorId: agent.id,
                  entityType: "call", entityId: callId,
                  metadata: { direction: "inbound", status: "completed", agentName: agent.name },
                });
              }
            } catch { /* journal is best-effort */ }
          })();
          setTimeout(() => {
            try { socket.close(); } catch {}
          }, 1500).unref?.();
        },
        onSttBegin(sessionId) {
          prisma.call.update({ where: { id: callId }, data: { assemblySessionId: sessionId } }).catch((e) => { app.log.warn({ callId, err: String(e) }, "call sessionId write failed"); });
        },
      });

      const start = () => {
        if (started) return;
        started = true;
        void bridge.start().catch((err) => {
          app.log.error({ callId, err: String(err) }, "byo bridge start failed");
          try { socket.close(1011, "voice cascade failed"); } catch {}
        });
      };

      hookApi = {
        onStart() {
          if (pendingStartInfo?.streamSid) streamSid = pendingStartInfo.streamSid;
          if (pendingStartInfo?.callSid) {
            prisma.call.update({ where: { id: callId }, data: { twilioCallSid: pendingStartInfo.callSid } }).catch((e) => { app.log.warn({ callId, err: String(e) }, "call twilioSid write failed"); });
          }
          pendingStartInfo = null;
          for (const b64 of pendingAudio.splice(0)) {
            socket.send(JSON.stringify({ event: "media", streamSid, media: { payload: b64 } }));
          }
          start();
        },
        onMedia(payload) {
          bridge.media(payload);
        },
        onStop() {
          bridge.stop("twilio-stop");
        },
        onClose() {
          bridge.stop("twilio-close");
        },
        onMark(name) {
          bridge.mark(name);
        },
      };
      hookApi.onStart();

      // Media/stop buffered before the bridge existed.
      for (const payload of earlyMedia.splice(0)) bridge.media(payload);
      if (pendingStop) {
        pendingStop = false;
        bridge.stop("twilio-stop");
      }
    }

    // Load agent, then run our BYO cascade.
    async function runBridge() {
      const agent = await loadBridgeAgent(agentId);
      if (!agent) {
        socket.close(1008, "agent not found");
        return;
      }
      await runByoCascade(agent as AgentWithVoice);
    }

    void ensureSetup();
  });

};
