import type { FastifyPluginAsync } from "fastify";
import { Prisma } from "@prisma/client";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import {
  normalizeOptParam,
  shouldLookupCallerName,
} from "../twilio/callDetails.js";
import { fetchCallerName, fetchRecordingMedia } from "../twilio/client.js";
import { verifyTwilioFormWebhook, verifyTwilioJsonWebhook } from "../twilio/signature.js";
import { buildMediaStreamTwiml, twimlResponse } from "../twilio/twiml.js";
import {
  extractTranscriptSegments,
  isCompletedStatus,
  isFailedStatus,
  isTerminalCallStatus,
  joinTranscriptSentences,
  normalizeCallStatus,
  startCallRecording,
  startCallRecordingResilient,
} from "../twilio/voiceConfigs.js";
import { transcribeRecording } from "../twilio/aaiTranscript.js";
import { backfillCallCost } from "../twilio/callBackfill.js";
import {
  lookupAuthTokenByAccountSid,
  resolveCredsForCall,
  resolveCredsForNumber,
} from "../twilio/resolveCreds.js";
import { recordActivity } from "../crm/core/services/activity.js";
import { createMediaStreamToken, verifyMediaStreamToken } from "../voice/mediaToken.js";

// Module-global hit buffer (read by facade debug routes). Survives plugin reload.
export const twilioHits: Array<{ ts: string; body: unknown; to: string; from: string; callSid: string }> = [];

// PII-safe logging helper: extracts last 4 digits, masks full phone numbers
export function webhookLogFields(callSid: string, from: string, to: string): {
  callSid: string;
  fromLast4: string;
  toLast4: string;
} {
  const last4 = (num: string) => (num.replace(/[^\d]/g, "").slice(-4) || "");
  return { callSid, fromLast4: last4(from), toLast4: last4(to) };
}

// Per-agent serialization for the voice busy-check + create, mirroring
// lockEmployeeSlot in crm/core/services/appointments. Taken inside a transaction
// before the count reads committed state so concurrent calls for the same agent
// cannot both pass the maxConcurrentCalls gate.
function lockAgentCallSlot(tx: Prisma.TransactionClient, agentId: string): Promise<unknown> {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${agentId}, 0))`;
}

// Twilio webhooks — POST-only (GET skipped signature validation, so no GET route).
export const twilioWebhooksRoutes: FastifyPluginAsync<{ config: Config }> = async (
  app,
  { config },
) => {
  // ponytail: stash raw JSON bytes for the Twilio bodySHA256 check —
  // the default parser drops them, and re-stringify would differ in
  // whitespace/key order. Encapsulated: affects only this plugin's routes
  // (/twilio/* JSON callbacks); other route plugins keep the default parser.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    (req as unknown as { rawBodyString?: string }).rawBodyString = body as string;
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  // Multitenant Twilio auth: Twilio signs every form webhook with
  // X-Twilio-Signature = HMAC-SHA1(fullUrl + sorted params, user AuthToken).
  // Tenant is resolved by AccountSid from the body (Twilio always sends it
  // in form webhooks) — no shared secret, each user's own token verifies.
  // Returns true when the request was rejected (caller must `return`).
  async function rejectIfForgedTwilioForm(
    req: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
    body: Record<string, unknown>,
  ): Promise<boolean> {
    if (process.env.TWILIO_SKIP_SIGNATURE === "1" && config.nodeEnv !== "production") {
      req.log.warn("twilio signature check skipped via TWILIO_SKIP_SIGNATURE=1");
      return false;
    }
    const accountSid = String((body as Record<string, unknown>)?.AccountSid ?? "");
    if (!accountSid) {
      await reply.code(403).send({ error: "missing AccountSid", code: "invalid_twilio_signature" });
      return true;
    }
    const rawPath = req.raw.url ?? req.url;
    const fullUrl = `${config.publicBaseUrl}${rawPath}`;
    const params = Object.fromEntries(
      Object.entries(body ?? {}).map(([k, v]) => [k, String(v ?? "")]),
    );
    const signature = String(req.headers["x-twilio-signature"] ?? "");
    const res = await verifyTwilioFormWebhook({
      fullUrl,
      params,
      signature,
      accountSid,
      lookupAuthToken: (sid) => lookupAuthTokenByAccountSid(sid, config),
    });
    if (!res.ok) {
      req.log.warn({ accountSid, reason: res.reason }, "twilio signature rejected");
      await reply.code(403).send({ error: "invalid Twilio signature", code: "invalid_twilio_signature" });
      return true;
    }
    return false;
  }

  // Twilio webhook — incoming call. Twilio POSTs x-www-form-urlencoded with CallSid, From, To, etc.
  async function handleTwilioVoice(
    req: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
  ) {
    const body = (req.body as Record<string, string> | undefined) ?? {};
    if (req.method === "POST" && await rejectIfForgedTwilioForm(req, reply, body as Record<string, unknown>)) return;
    const query = req.query as Record<string, string> | undefined;
    const callSid = String(body?.CallSid ?? body?.call_sid ?? (query as Record<string, string>)?.CallSid ?? (query as Record<string, string>)?.call_sid ?? "");
    const fromRaw = String(body?.From ?? (body as Record<string, string>)?.from ?? query?.From ?? (query as Record<string, string>)?.from ?? "");
    const toRaw = String(body?.To ?? (body as Record<string, string>)?.to ?? query?.To ?? (query as Record<string, string>)?.to ?? "");
    const from = fromRaw.replace(/[^+0-9]/g, "");
    const to = toRaw.replace(/[^+0-9]/g, "");
    const fromNorm = from.startsWith("+") ? from : from ? `+${from}` : "";
    const toNorm = to.startsWith("+") ? to : to ? `+${to}` : "";
    const fromLookup = fromNorm;
    const toLookup = toNorm;
    const fromCountry = normalizeOptParam(body?.FromCountry ?? query?.FromCountry);
    const callerName = normalizeOptParam(body?.CallerName ?? query?.CallerName);
    app.log.info({ ...webhookLogFields(callSid, fromLookup, toLookup) }, "twilio voice incoming");
    const hit: Record<string, unknown> = { ts: new Date().toISOString(), ...webhookLogFields(callSid, fromLookup, toLookup) };
    twilioHits.push(hit as never);
    if (twilioHits.length > 50) twilioHits.shift();

    // Find phoneNumber by To (inbound) or From (outbound test)
    let pn = to ? await prisma.phoneNumber.findFirst({ where: { phoneNumber: to } }) : null;
    let agent = null as Awaited<ReturnType<typeof prisma.agent.findFirst>> | null;
    const routable = {};
    if (pn) {
      agent = await prisma.agent.findFirst({ where: { defaultNumberId: pn.id, status: "active", ...routable } });
      if (!agent) {
        agent = await prisma.agent.findFirst({ where: { userId: pn.userId, status: "active", ...routable }, orderBy: { updatedAt: "desc" } });
      }
    }
    // fallback for outbound test: lookup by From only when To matched nothing
    if (!pn && from) {
      const pnFrom = await prisma.phoneNumber.findFirst({ where: { phoneNumber: from } });
      if (pnFrom) {
        pn = pnFrom;
        agent = await prisma.agent.findFirst({ where: { defaultNumberId: pnFrom.id, status: "active", ...routable } });
        if (!agent) {
          agent = await prisma.agent.findFirst({ where: { userId: pnFrom.userId, status: "active", ...routable }, orderBy: { updatedAt: "desc" } });
        }
      }
    }
    const pnPhone = pn?.phoneNumber ?? null;
    const agentId = agent?.id ?? null;
    app.log.info({ to, from, pn: pnPhone, agentId }, "twilio voice lookup");
    if (!agent) {
      app.log.warn({ to, from, pnId: pn?.id ?? null, agentFound: !!agent }, "twilio voice no agent");
      const debugUserId = pn?.userId;
      if (debugUserId) {
        try {
          await prisma.call.create({
            data: {
              userId: debugUserId,
              agentId: null,
              phoneNumberId: pn?.id ?? null,
              twilioCallSid: callSid || `debug-${Date.now()}`,
              direction: "inbound",
              status: "no-agent",
              from: from || "unknown",
              to: to || pn?.phoneNumber || "",
              fromCountry,
              callerName,
            },
          });
        } catch (e) {
          app.log.warn({ callSid, err: String(e) }, "twilio voice no-agent audit write failed");
        }
      }
      reply.type("text/xml");
      return twimlResponse(`<Say>Agent not configured. Please contact support.</Say><Hangup/>`);
    }

    // Busy check + create, serialized per agent so concurrent calls for the same
    // agent cannot both pass the maxConcurrentCalls gate. The advisory lock is
    // taken inside a transaction before the count reads committed state, and the
    // TwiML reply is sent only after the transaction commits.
    type CallDecision =
      | { kind: "busy" }
      | { kind: "forwarded"; reserveNumber: string }
      | { kind: "created"; call: Awaited<ReturnType<typeof prisma.call.create>> };

    const decision = await prisma.$transaction<CallDecision>(
      async (tx) => {
        await lockAgentCallSlot(tx, agent.id);

        const activeCalls = await tx.call.count({ where: { agentId: agent.id, status: "in-progress" } });
        if (activeCalls >= agent.maxConcurrentCalls) {
          if (agent.fallbackStrategy === "forward" && agent.reserveNumberId) {
            const reserve = await tx.phoneNumber.findUnique({ where: { id: agent.reserveNumberId } });
            if (reserve) {
              await tx.call.create({
                data: {
                  userId: agent.userId,
                  agentId: agent.id,
                  phoneNumberId: pn?.id ?? null,
                  twilioCallSid: callSid || null,
                  direction: "inbound",
                  status: "busy-forwarded",
                  from: from || "unknown",
                  to: to || pn?.phoneNumber || "",
                  fromCountry,
                  callerName,
                },
              });
              return { kind: "forwarded", reserveNumber: reserve.phoneNumber };
            }
          }
          return { kind: "busy" };
        }

        // Not busy — idempotent create (Twilio retries same CallSid on timeout/500;
        // unique twilioCallSid would P2002 -> 500 -> Twilio plays application-error robot)
        let call = callSid ? await tx.call.findFirst({ where: { twilioCallSid: callSid } }) : null;
        if (!call) {
          call = await tx.call.create({
            data: {
              userId: agent.userId,
              agentId: agent.id,
              businessId: agent.businessId ?? null,
              phoneNumberId: pn?.id ?? null,
              twilioCallSid: callSid || null,
              direction: "inbound",
              status: "in-progress",
              from: from || "unknown",
              to: to || pn?.phoneNumber || "",
              fromCountry,
              callerName,
            },
          });
          // ponytail: start Twilio recording ONLY on the create path — retries hit the
          // findFirst branch above and must not start a second recording. Fire-and-forget:
          // the TwiML response below must go out even if the Recording API is down.
          if (agent.callRecord && callSid) {
            void (async () => {
              try {
                const creds = pn ? await resolveCredsForNumber(pn.id, config) : null;
                if (!creds) return;
                const pnAcc = pn?.twilioAccountId ? await prisma.twilioAccount.findUnique({ where: { id: pn.twilioAccountId } }) : null;
                const recordingConfigId = pnAcc?.recordingConfigId ?? agent.recordingConfigId;
                if (!recordingConfigId) {
                  app.log.warn({ callSid }, "call recording skipped — no recording config on number account");
                  return;
                }
                const started = await startCallRecordingResilient(() => startCallRecording(
                  config, creds.accountSid, creds.authToken,
                  callSid, recordingConfigId, `${config.publicBaseUrl}/twilio/recording-callback`,
                ));
                if (!started) {
                  app.log.warn({ callSid }, "call recording never became eligible — no recording/transcript for this call");
                }
              } catch (e) {
                const t = e as { status?: number; code?: number | null };
                app.log.warn({ callSid, twilioStatus: t?.status, twilioCode: t?.code, err: String(e) }, "call recording start failed");
              }
            })();
          }
        }
        return { kind: "created", call };
      },
      { timeout: 30_000, maxWait: 30_000 },
    );

    reply.type("text/xml");
    if (decision.kind === "busy") {
      return twimlResponse(`<Say>All agents are busy, please try again later.</Say><Hangup/>`);
    }
    if (decision.kind === "forwarded") {
      return twimlResponse(`<Dial>${decision.reserveNumber}</Dial>`);
    }

    const call = decision.call;
    // ponytail: CNAM dip result usually arrives as CallerName in the webhook;
    // Lookup v2 is only the fallback when the flag is on but the name came back empty (US/NANP only).
    if (shouldLookupCallerName(callerName, pn?.callerNameLookup ?? false, fromNorm)) {
      void (async () => {
        try {
          const creds = pn ? await resolveCredsForNumber(pn.id, config) : null;
          if (!creds) return;
          const name = await fetchCallerName(
            config, creds.accountSid, creds.authToken, fromNorm,
          );
          if (name) await prisma.call.update({ where: { id: call.id }, data: { callerName: name } });
        } catch (e) {
          app.log.warn({ callId: call.id, err: String(e) }, "caller name lookup failed");
        }
      })();
    }

    const streamUrl = `${config.publicBaseUrl.replace(/^https:/, "wss:")}/media-stream`;
    app.log.info({ callSid, agentId: agent.id, streamUrl }, "TwiML Stream");
    const mediaToken = createMediaStreamToken(call.id, agent.id, config.sessionSecret);
    return buildMediaStreamTwiml(streamUrl, call.id, agent.id, mediaToken);
  }

  app.post("/twilio/voice", handleTwilioVoice);

  // Twilio Status Callback — fires on call status changes.
  async function handleTwilioStatus(
    req: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
  ) {
    const b = (req.body as Record<string, string> | undefined) ?? {};
    if (req.method === "POST" && await rejectIfForgedTwilioForm(req, reply, b as Record<string, unknown>)) return;
    const callSid = String(b?.CallSid ?? "");
    const status = String(b?.CallStatus ?? "");
    const from = String(b?.From ?? "");
    const to = String(b?.To ?? "");
    const duration = b?.CallDuration ? Number(b.CallDuration) : undefined;
    app.log.info({ callSid, status, from, to, duration }, "twilio status callback");
    const statusNorm = normalizeCallStatus(status);
    if (callSid && isTerminalCallStatus(statusNorm)) {
      try {
        const existing = await prisma.call.findFirst({ where: { twilioCallSid: callSid } });
        if (!existing) { reply.type("text/xml"); return twimlResponse(""); }
        const patch: Record<string, unknown> = { status: statusNorm, durationSeconds: duration };
        const statusCountry = normalizeOptParam(b?.FromCountry);
        const statusCaller = normalizeOptParam(b?.CallerName);
        if (!existing.fromCountry && statusCountry) patch.fromCountry = statusCountry;
        if (!existing.callerName && statusCaller) patch.callerName = statusCaller;
        const wasTerminal = isTerminalCallStatus(existing.status);
        await prisma.call.update({ where: { id: existing.id }, data: patch });
        if (!existing.cost) backfillCallCost(existing.id, callSid, 0, config, app.log);
        if (!wasTerminal && existing.businessId) {
          let agentName: string | undefined;
          if (existing.agentId) {
            try {
              agentName = (await prisma.agent.findFirst({ where: { id: existing.agentId }, select: { name: true } }))?.name;
            } catch { /* journal titles fall back to caller/from */ }
          }
          await recordActivity({
            businessId: existing.businessId, eventType: "call",
            actorType: existing.agentId ? "agent" : "ambiguous", actorId: existing.agentId ?? undefined,
            entityType: "call", entityId: existing.id,
            metadata: {
              direction: existing.direction, status: statusNorm,
              durationSeconds: duration ?? existing.durationSeconds ?? undefined,
              callerName: existing.callerName ?? statusCaller ?? undefined,
              from: existing.from, agentName,
            },
          });
        }
      } catch (e) {
        app.log.warn({ callSid, err: String(e) }, "twilio status update failed");
      }
    }
    reply.type("text/xml");
    return twimlResponse("");
  }

  app.post("/twilio/status", handleTwilioStatus);

  // Recording status callback.
  async function handleRecordingCallback(
    req: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
  ) {
    const b = (req.body as Record<string, string> | undefined) ?? {};
    if (req.method === "POST" && await rejectIfForgedTwilioForm(req, reply, b as Record<string, unknown>)) return;
    const callSid = String(b?.CallSid ?? "");
    const recordingSid = String(b?.RecordingSid ?? "");
    const status = String(b?.RecordingStatus ?? "");
    app.log.info({ callSid, recordingSid, status }, "twilio recording callback");
    if (callSid && recordingSid && isCompletedStatus(status)) {
      try {
        const existing = await prisma.call.findFirst({ where: { twilioCallSid: callSid } });
        if (existing) {
          await prisma.call.update({ where: { id: existing.id }, data: { twilioRecordingSid: recordingSid } });
          if (existing.agentId) {
            void (async () => {
              try {
                const agent = await prisma.agent.findUnique({ where: { id: existing.agentId! } });
                if (!agent?.callTranscript) return;
                const creds = await resolveCredsForCall(existing.id, config);
                if (!creds) return;
                const media = await fetchRecordingMedia(config, creds.accountSid, creds.authToken, recordingSid);
                const result = await transcribeRecording({
                  apiKey: config.assemblyAiApiKey,
                  audio: media.bytes,
                  contentType: media.contentType,
                  onProgress: (status) => app.log.info({ callSid, recordingSid, status }, "aai transcript progress"),
                });
                if (!result.text) {
                  app.log.warn({ callSid, recordingSid }, "aai transcript empty — nothing stored");
                  return;
                }
                const updated = await prisma.call.updateMany({
                  where: { twilioRecordingSid: recordingSid },
                  data: { transcriptText: result.text, timelineJson: result.segments as unknown as Prisma.InputJsonValue },
                });
                app.log.info(
                  { callSid, recordingSid, updated: updated.count, chars: result.text.length, language: result.language },
                  "aai transcript stored",
                );
              } catch (e) {
                app.log.warn({ callSid, recordingSid, err: String(e) }, "aai transcript failed");
              }
            })();
          }
        }
      } catch (e) {
        app.log.warn({ callSid, err: String(e) }, "twilio recording callback update failed");
      }
    }
    reply.type("text/xml");
    return twimlResponse("");
  }

  app.post("/twilio/recording-callback", handleRecordingCallback);

  // Batch transcription webhook (JSON body from voice.twilio.com).
  async function handleTranscriptCallback(
    req: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
  ) {
    const b = (req.body as {
      status?: unknown; sourceId?: unknown;
      participants?: Array<{ type?: unknown }>;
      sentences?: Array<{ text?: unknown; audioChannelIndex?: unknown; participantIndex?: unknown; confidence?: unknown; languageCode?: unknown; startTimeSeconds?: unknown; endTimeSeconds?: unknown }>;
    } | undefined) ?? {};
    // Strict: JSON callbacks carry no AccountSid — tenant is resolved via
    // sourceId -> Call.twilioRecordingSid -> TwilioAccount, signature uses the
    // bodySHA256 scheme (HMAC-SHA1 over full URL incl. ?bodySHA256 query).
    if (req.method === "POST") {
      try {
        const rawBody = (req as unknown as { rawBodyString?: string }).rawBodyString ?? "";
        const fullUrl = `${config.publicBaseUrl}${req.raw.url ?? req.url}`;
        const signature = String(req.headers["x-twilio-signature"] ?? "");
        const srcId = String((b as Record<string, unknown>)?.sourceId ?? "");
        const res = await verifyTwilioJsonWebhook({
          fullUrl,
          rawBody,
          signature,
          lookupAuthToken: async () => {
            if (!srcId) return null;
            const call = await prisma.call.findFirst({ where: { twilioRecordingSid: srcId } });
            if (!call) return null;
            const creds = await resolveCredsForCall(call.id, config);
            return creds?.authToken ?? null;
          },
        });
        if (!res.ok || !res.bodySHA256Matches) {
          req.log.warn(
            { sourceId: srcId || null, reason: res.ok ? undefined : res.reason, hasSignature: Boolean(signature), hasQuery: fullUrl.includes("bodySHA256") },
            "twilio transcript signature rejected",
          );
          return reply.code(403).send({ error: "invalid Twilio signature", code: "invalid_twilio_signature" });
        }
        req.log.info({ sourceId: srcId, bodySHA256Matches: res.bodySHA256Matches }, "twilio transcript signature verified");
      } catch (e) {
        req.log.warn({ err: String(e) }, "transcript signature check infra failure — rejecting");
        return reply.code(403).send({ error: "invalid Twilio signature", code: "invalid_twilio_signature" });
      }
    }
    const status = String(b?.status ?? "");
    const sourceId = String(b?.sourceId ?? "");
    const sentenceCount = Array.isArray(b?.sentences) ? b.sentences.length : 0;
    app.log.info({ status, sourceId, sentenceCount }, "twilio transcript callback");
    if (isCompletedStatus(status) && sourceId) {
      try {
        const text = joinTranscriptSentences({ sentences: b.sentences });
        if (text) {
          const segments = extractTranscriptSegments({ participants: b.participants, sentences: b.sentences });
          const updated = await prisma.call.updateMany({ where: { twilioRecordingSid: sourceId, transcriptText: null }, data: { transcriptText: text, timelineJson: segments as unknown as Prisma.InputJsonValue } });
          app.log.info({ sourceId, updated: updated.count, chars: text.length }, "twilio transcript stored");
          if (updated.count === 0) {
            app.log.warn({ sourceId }, "legacy transcript ignored (row missing or already has a transcript)");
          }
        } else {
          app.log.warn({ sourceId, sentenceCount }, "twilio transcript empty — nothing stored");
        }
      } catch (e) {
        app.log.warn({ sourceId, err: String(e) }, "twilio transcript store failed");
      }
    } else if (isFailedStatus(status)) {
      app.log.warn({ sourceId, body: JSON.stringify(b).slice(0, 500) }, "twilio batch transcription failed");
    } else if (!isCompletedStatus(status)) {
      app.log.warn({ status, sourceId }, "twilio transcript unexpected status — ignored");
    }
    return reply.code(200).send({ received: true });
  }

  app.post("/twilio/transcript", handleTranscriptCallback);
};
