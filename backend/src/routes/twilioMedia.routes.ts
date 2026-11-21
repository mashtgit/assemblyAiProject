import type { FastifyPluginAsync } from "fastify";
import { Prisma } from "@prisma/client";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { normalizeOptParam, parseCallPrice, parseDirectionParam, shouldLookupCallerName, type DirectionFilter } from "../twilio/callDetails.js";
import { fetchCallerName, fetchCallPrice, deleteTwilioRecording, fetchRecordingMedia, mapRecordingProxyError, hangupTwilioCall } from "../twilio/client.js";
import { verifyTwilioFormWebhook, verifyTwilioJsonWebhook } from "../twilio/signature.js";
import { extractTranscriptSegments, isCompletedStatus, isFailedStatus, isTerminalCallStatus, joinTranscriptSentences, normalizeCallStatus, startCallRecording, startCallRecordingResilient, submitBatchTranscription } from "../twilio/voiceConfigs.js";
import { lookupAuthTokenByAccountSid, resolveCredsForCall, resolveCredsForNumber } from "../twilio/resolveCreds.js";
import { buildLlm, providerFor } from "../voice/llm/resolve.js";
import { createByoBridge } from "../voice/byoBridge.js";
import { agentVoiceEngine } from "../voice/engine.js";
import { createMediaStreamToken, verifyMediaStreamToken } from "../voice/mediaToken.js";
import WebSocket from "ws";

// Twilio Media Streams ↔ AssemblyAI Voice Agent bridge (Media Streams, not SIP)
// ponytail: zero transcoding — Twilio pcmu 8k <-> AssemblyAI audio/pcmu 8k base64 relay

function twimlResponse(xml: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${xml}</Response>`;
}

function xmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&apos;");
}

export function buildMediaStreamTwiml(streamUrl: string, callId: string, agentId: string, token: string): string {
  return twimlResponse(
    `<Connect><Stream url="${xmlAttribute(streamUrl)}">` +
    `<Parameter name="callId" value="${xmlAttribute(callId)}"/>` +
    `<Parameter name="agentId" value="${xmlAttribute(agentId)}"/>` +
    `<Parameter name="token" value="${xmlAttribute(token)}"/>` +
    `</Stream></Connect>`,
  );
}

// Lazy cost backfill predicate (Task 8): terminal calls older than 5 min with
// no cost never got priced (e.g. restart ate the in-memory retries) — refetch
// on next dashboard read, fire-and-forget. Pure for testability.
export function shouldBackfillCost(
  call: { status: unknown; cost: unknown; updatedAt: Date | string; twilioCallSid: unknown },
  nowMs = Date.now(),
): boolean {
  if (call.cost != null) return false;
  if (!isTerminalCallStatus(call.status)) return false;
  if (!call.twilioCallSid) return false;
  const updated = call.updatedAt instanceof Date ? call.updatedAt.getTime() : Date.parse(call.updatedAt);
  if (Number.isNaN(updated)) return false;
  return nowMs - updated > 5 * 60_000;
}

const twilioHits: Array<{ ts: string; body: unknown; to: string; from: string; callSid: string }> = [];

function wssUrlFromHttp(httpUrl: string, path: string): string {
  const u = new URL(httpUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = path;
  u.search = "";
  return u.toString();
}

export const twilioMediaRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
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
    opts?: { allowMissingAccount?: boolean },
  ): Promise<boolean> {
    if (process.env.TWILIO_SKIP_SIGNATURE === "1" && config.nodeEnv !== "production") {
      req.log.warn("twilio signature check skipped via TWILIO_SKIP_SIGNATURE=1");
      return false;
    }
    const accountSid = String((body as Record<string, unknown>)?.AccountSid ?? "");
    if (!accountSid) {
      if (opts?.allowMissingAccount) {
        req.log.warn("twilio webhook without AccountSid — signature check skipped");
        return false;
      }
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

  if (config.nodeEnv !== "production") {
    app.get("/debug/twilio-hits", async () => {
      return { hits: twilioHits.slice(-20).reverse() };
    });
    app.get("/debug/calls", async (req) => {
      const all = await prisma.call.findMany({ orderBy: { createdAt: 'desc' }, take: 10 });
      return { calls: all };
    });
  }
  // Twilio webhook — incoming call. Twilio POSTs x-www-form-urlencoded with CallSid, From, To, etc.
  // POST-only: GET skipped signature validation, so no GET route exists.
  async function handleTwilioVoice(req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) {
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
    app.log.info({ body, query, callSid, from: fromLookup, to: toLookup, headers: req.headers }, "twilio voice incoming");
    const hit: Record<string, unknown> = { ts: new Date().toISOString(), body, query, to: toLookup, from: fromLookup, callSid, toRaw, fromRaw };
    twilioHits.push(hit as never);
    if (twilioHits.length > 50) twilioHits.shift();

    // Find phoneNumber by To (inbound) or From (outbound test)
    let pn = to ? await prisma.phoneNumber.findFirst({ where: { phoneNumber: to } }) : null;
    let agent = null as Awaited<ReturnType<typeof prisma.agent.findFirst>> | null;
    // Legacy agents route through their AssemblyAI deployment; byo agents are
    // served by our cascade, so they do not need assemblyAgentId.
    const routable = config.voiceEngine === "legacy"
      ? { assemblyAgentId: { not: null } }
      : { OR: [{ voiceEngine: "byo" }, { assemblyAgentId: { not: null } }] };
    if (pn) {
      agent = await prisma.agent.findFirst({ where: { defaultNumberId: pn.id, status: "active", ...routable } });
      if (!agent) {
        agent = await prisma.agent.findFirst({ where: { userId: pn.userId, status: "active", ...routable }, orderBy: { updatedAt: "desc" } });
      }
    }
    // fallback for outbound test: lookup by From only when To matched nothing (e.g., From=+14143..., To=+995...)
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
    const engine = agentVoiceEngine(config, agent);

    (hit as Record<string,unknown>).pn = pn?.phoneNumber ?? null;
    (hit as Record<string,unknown>).agentId = agent?.id ?? null;
    (hit as Record<string,unknown>).assemblyId = agent?.assemblyAgentId ?? null;
    (hit as Record<string,unknown>).engine = engine;
    app.log.info({ to, from, pn: pn?.phoneNumber ?? null, agentId: agent?.id ?? null, assemblyId: agent?.assemblyAgentId ?? null, engine }, "twilio voice lookup");
    // Legacy requires its remote deployment; byo needs only the local active row.
    if (!agent || (engine === "legacy" && !agent.assemblyAgentId)) {
      app.log.warn({ to, from, pnId: pn?.id ?? null, agentFound: !!agent }, "twilio voice no agent");
      const debugUserId = pn?.userId ?? agent?.userId;
      if (debugUserId) {
        try {
          await prisma.call.create({
            data: {
              userId: debugUserId,
              agentId: agent?.id ?? null,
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

    // Busy check: activeCalls >= maxConcurrentCalls
    const activeCalls = await prisma.call.count({ where: { agentId: agent.id, status: "in-progress" } });
    if (activeCalls >= agent.maxConcurrentCalls) {
      // fallbackStrategy
      if (agent.fallbackStrategy === "forward" && agent.reserveNumberId) {
        const reserve = await prisma.phoneNumber.findUnique({ where: { id: agent.reserveNumberId } });
        if (reserve) {
          // create Call record as busy-forwarded
          // shortcut: forwarded calls carry the ingress number; cost/record/hangup resolve ingress-sub creds,
          // wrong when PSTN leg belongs to the reserve number — fix with a forwarded-to column if cost accuracy matters.
          await prisma.call.create({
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
          reply.type("text/xml");
          return twimlResponse(`<Dial>${reserve.phoneNumber}</Dial>`);
        }
      }
      // default busy handling
      reply.type("text/xml");
      return twimlResponse(`<Say>All agents are busy, please try again later.</Say><Hangup/>`);
    }

    // Not busy — idempotent create (Twilio retries same CallSid on timeout/500;
    // unique twilioCallSid would P2002 -> 500 -> Twilio plays application-error robot)
    let call = callSid ? await prisma.call.findFirst({ where: { twilioCallSid: callSid } }) : null;
    if (!call) {
      call = await prisma.call.create({
        data: {
          userId: agent.userId,
          agentId: agent.id,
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
            // per-account voice config: number's account wins, agent field is legacy fallback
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

    const streamUrl = wssUrlFromHttp(config.publicBaseUrl, "/media-stream");
    app.log.info({ callSid, agentId: agent.id, streamUrl }, "TwiML Stream");
    reply.type("text/xml");
    // Twilio sends nested Parameter values in start.customParameters; query
    // parameters on Stream URLs are not a reliable identity channel.
    const mediaToken = createMediaStreamToken(call.id, agent.id, config.sessionSecret);
    return buildMediaStreamTwiml(streamUrl, call.id, agent.id, mediaToken);
  }

  app.post("/twilio/voice", handleTwilioVoice);

  // Twilio Status Callback — fires on call status changes (initiated/ringing/answered/completed/failed/busy/no-answer).
  // Logs Twilio's view of the call and records terminal status into the Call row (visible in /dashboard Calls).
  // ponytail: in-memory retries only (30s, 5min). A restart between call end and backfill
  // leaves cost NULL — acceptable per spec; a future backfill script can cover WHERE cost IS NULL.
  function backfillCallCost(
    callId: string,
    callSid: string,
    attempt: number,
  ): void {
    const delays = [0, 30_000, 300_000];
    const run = async () => {
      try {
        const creds = await resolveCredsForCall(callId, config);
        if (!creds) return;
        const data = await fetchCallPrice(
          config, creds.accountSid, creds.authToken, callSid,
        );
        const parsed = parseCallPrice(data);
        if (parsed) {
          await prisma.call.update({
            where: { id: callId }, data: { cost: parsed.cost, costUnit: parsed.costUnit },
          });
          return;
        }
        if (attempt + 1 < delays.length) scheduleNext();
        else app.log.warn({ callId, callSid }, "call price still null after retries");
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
          app.log.warn({ callId, callSid, err: String(e) }, "call price fetch refused, not retrying");
          return;
        }
        if (attempt + 1 < delays.length) scheduleNext();
        else app.log.warn({ callId, callSid, err: String(e) }, "call price fetch failed after retries");
      }
    };
    const scheduleNext = () => {
      const t = setTimeout(() => backfillCallCost(callId, callSid, attempt + 1), delays[attempt + 1]);
      if (typeof (t as unknown as { unref?: unknown }).unref === "function") {
        (t as unknown as { unref: () => void }).unref();
      }
    };
    // ponytail: the first call runs now (delays[0] = 0 documents that); delayed invocations
    // re-enter here after their timeout and must also run — hence unconditional.
    void run();
  }

  async function handleTwilioStatus(req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) {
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
        // ponytail: status callback repeats geo/CNAM params — only fill gaps, never overwrite voice-time values.
        const statusCountry = normalizeOptParam(b?.FromCountry);
        const statusCaller = normalizeOptParam(b?.CallerName);
        if (!existing.fromCountry && statusCountry) patch.fromCountry = statusCountry;
        if (!existing.callerName && statusCaller) patch.callerName = statusCaller;
        await prisma.call.update({ where: { id: existing.id }, data: patch });
        // ponytail: price is absent from webhooks — lazy backfill from the Call Resource, never blocking the 200.
        if (!existing.cost) backfillCallCost(existing.id, callSid, 0);
      } catch (e) {
        app.log.warn({ callSid, err: String(e) }, "twilio status update failed");
      }
    }
    reply.type("text/xml");
    return twimlResponse("");
  }

  app.post("/twilio/status", handleTwilioStatus);

  // Recording status callback (RecordingStatusCallbackEvent=completed only).
  // Stores the RecordingSid, then submits batch transcription when the agent wants it.
  async function handleRecordingCallback(req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) {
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
          // ponytail: transcription submit is fire-and-forget (never block the 200);
          // failures land in logs, the RE sid stays on the row for a manual retry.
          if (existing.agentId) {
            void (async () => {
              try {
                const agent = await prisma.agent.findUnique({ where: { id: existing.agentId! } });
                if (!agent?.callTranscript) return;
                // per-account voice config: number's account wins, agent field is legacy fallback
                const tpn = existing.phoneNumberId ? await prisma.phoneNumber.findUnique({ where: { id: existing.phoneNumberId } }) : null;
                const tpnAcc = tpn?.twilioAccountId ? await prisma.twilioAccount.findUnique({ where: { id: tpn.twilioAccountId } }) : null;
                const transcriptionConfigId = tpnAcc?.transcriptionConfigId ?? agent.transcriptionConfigId;
                if (!transcriptionConfigId) {
                  app.log.warn({ callSid, recordingSid }, "batch transcription skipped — no transcription config on number account");
                  return;
                }
                const creds = await resolveCredsForCall(existing.id, config);
                if (!creds) return;
                await submitBatchTranscription(
                  creds.accountSid, creds.authToken,
                  transcriptionConfigId, recordingSid, existing.from, existing.to,
                );
              } catch (e) {
                app.log.warn({ callSid, recordingSid, err: String(e) }, "batch transcription submit failed");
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
  // ponytail: store the transcript even if the agent flag was turned off mid-flight —
  // the job was already paid for on the user's Twilio bill.
  async function handleTranscriptCallback(req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) {
    const b = (req.body as {
      status?: unknown; sourceId?: unknown;
      participants?: Array<{ type?: unknown }>;
      sentences?: Array<{ text?: unknown; audioChannelIndex?: unknown; participantIndex?: unknown; confidence?: unknown; languageCode?: unknown; startTimeSeconds?: unknown; endTimeSeconds?: unknown }>;
    } | undefined) ?? {};
    // Strict: JSON callbacks carry no AccountSid — tenant is resolved via
    // sourceId -> Call.twilioRecordingSid -> TwilioAccount, signature uses the
    // bodySHA256 scheme (HMAC-SHA1 over full URL incl. ?bodySHA256 query).
    // Verified live 2026-10-10: real Twilio callbacks pass with
    // {ok:true, bodySHA256Matches:true}. Fail CLOSED on bad signature, fail
    // OPEN on infra exceptions (a DB blip must not drop a paid transcript).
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
        if (!res.ok) {
          req.log.warn(
            { sourceId: srcId || null, reason: res.reason, hasSignature: Boolean(signature), hasQuery: fullUrl.includes("bodySHA256") },
            "twilio transcript signature rejected",
          );
          return reply.code(403).send({ error: "invalid Twilio signature", code: "invalid_twilio_signature" });
        }
        req.log.info({ sourceId: srcId, bodySHA256Matches: res.bodySHA256Matches }, "twilio transcript signature verified");
      } catch (e) {
        req.log.warn({ err: String(e) }, "transcript signature check infra failure — allowing (fail open)");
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
          // ponytail: timelineJson doubles as speaker segments (no migration); flat text stays for old rows.
          const segments = extractTranscriptSegments({ participants: b.participants, sentences: b.sentences });
          const updated = await prisma.call.updateMany({ where: { twilioRecordingSid: sourceId }, data: { transcriptText: text, timelineJson: segments as unknown as Prisma.InputJsonValue } });
          app.log.info({ sourceId, updated: updated.count, chars: text.length }, "twilio transcript stored");
          if (updated.count === 0) {
            app.log.warn({ sourceId }, "twilio transcript matched no call row (unknown twilioRecordingSid)");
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
      else if (callId) {
        prisma.call.updateMany({ where: { id: callId, status: "in-progress" }, data: { status: "completed" } }).catch(() => {});
      }
    });

    socket.on("error", (err) => {
      clearTimeout(startAuthTimer);
      app.log.error(err, "Twilio ws error");
      if (hookApi) hookApi.onClose();
    });

    async function ensureSetup() {
      if (setupStarted || !callId || !agentId) return;
      setupStarted = true;
      try {
        await runBridge();
      } catch (err) {
        app.log.error(err, "media-stream setup failed");
        try { socket.close(); } catch {}
      }
    }

    type AgentWithVoice = NonNullable<Awaited<ReturnType<typeof prisma.agent.findUnique>>> & {
      ttsConfig: { provider: string; modelId: string } | null;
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

      const bridge = createByoBridge({
        agent: {
          name: agent.name,
          systemPrompt: agent.systemPrompt,
          greeting: agent.greeting,
          voice: agent.voice,
          languageCodes: agent.languageCodes,
          keyterms: agent.keyterms,
          maxDurationSeconds: agent.maxDurationSeconds,
        },
        callId,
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
        },
        llm,
        ttsProvider: providerFor(agent.ttsConfig),
        ttsModelId: agent.ttsConfig?.modelId ?? "assemblyai-tts-1",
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
          prisma.call.updateMany({ where: { id: callId, status: "in-progress" }, data: { status: "completed" } }).catch(() => {});
          setTimeout(() => {
            try { socket.close(); } catch {}
          }, 1500).unref?.();
        },
        onSttBegin(sessionId) {
          prisma.call.update({ where: { id: callId }, data: { assemblySessionId: sessionId } }).catch(() => {});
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
            prisma.call.update({ where: { id: callId }, data: { twilioCallSid: pendingStartInfo.callSid } }).catch(() => {});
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

    // Load agent, then run our cascade (byo) or the legacy AssemblyAI Voice Agent.
    async function runBridge() {
      const agent = await prisma.agent.findUnique({
        where: { id: agentId },
        include: { ttsConfig: true, externalLlmModel: true },
      });
      const engine = agentVoiceEngine(config, agent);
      if (!agent || (engine === "legacy" && !agent.assemblyAgentId)) {
        socket.close(1008, "agent not found");
        return;
      }
      if (engine === "byo") {
        await runByoCascade(agent as AgentWithVoice);
        return;
      }
      if (!config.assemblyAiApiKey) {
        socket.close(1011, "ASSEMBLYAI_API_KEY missing");
        return;
      }

      const aaiUrl = `wss://${config.aaiEndpointHost}/v1/ws`;
      const aaiWs = new WebSocket(aaiUrl, {
        headers: { Authorization: `Bearer ${config.assemblyAiApiKey}` },
      });

      let aaiReady = false;
      let twilioStreamSid: string | null = null;
      const pendingQueue: string[] = [];
      let maxDurationTimer: NodeJS.Timeout | null = null;
      // ponytail: single-flight teardown — every end path (end_call, max-duration,
      // Twilio stop/close, AAI close) funnels here so PSTN hangup + session.end run once.
      let ending = false;
      let twilioCallSid: string | null = null;
      let pendingEndCall: string | null = null;
      let goodbyeTimer: NodeJS.Timeout | null = null;
      // ponytail: per-call audio/turn counters — the bridge was blind here:
      // the 2026-09-29 silent call showed audio_duration null with zero logged
      // evidence whether Twilio media arrived or AAI transcribed/replied.
      let inboundFrames = 0;
      let outboundChunks = 0;

      // Helper to send to AAI when ready
      function sendToAai(obj: unknown) {
        const s = JSON.stringify(obj);
        if (aaiReady) aaiWs.send(s);
        else pendingQueue.push(s);
      }

      function clearMaxDurationTimer() {
        if (maxDurationTimer) { clearTimeout(maxDurationTimer); maxDurationTimer = null; }
      }

      function clearGoodbyeTimer() {
        if (goodbyeTimer) { clearTimeout(goodbyeTimer); goodbyeTimer = null; }
      }

      function markCompleted() {
        prisma.call.updateMany({ where: { id: callId, status: "in-progress" }, data: { status: "completed" } }).catch(() => {});
      }

      // Fire-and-forget PSTN hangup — never blocks teardown, 404 = already ended.
      function hangupPstn(reason: string) {
        void (async () => {
          try {
            let sid = twilioCallSid;
            if (!sid) {
              const row = await prisma.call.findUnique({ where: { id: callId } });
              if (!row?.twilioCallSid) return;
              sid = row.twilioCallSid;
            }
            const creds = await resolveCredsForCall(callId, config);
            if (!creds) return;
            await hangupTwilioCall(config, creds.accountSid, creds.authToken, sid);
          } catch (e) {
            app.log.warn({ callId, reason, err: String(e) }, "PSTN hangup failed");
          }
        })();
      }

      function teardown(reason: string) {
        if (ending) return;
        ending = true;
        clearMaxDurationTimer();
        clearGoodbyeTimer();
        app.log.info({ callId, reason, inboundFrames, outboundChunks }, "teardown -> session.end + PSTN hangup");
        if (inboundFrames === 0) {
          app.log.warn({ callId, reason }, "no inbound Twilio media frames received during call");
        }
        try {
          if (aaiWs.readyState === WebSocket.OPEN) sendToAai({ type: "session.end" });
        } catch {}
        try { socket.send(JSON.stringify({ event: "clear", streamSid: twilioStreamSid })); } catch {}
        hangupPstn(reason);
        markCompleted();
        // session.ended closes sockets; fallback forces them shut if it never arrives.
        setTimeout(() => {
          try { socket.close(); } catch {}
          try { aaiWs.close(); } catch {}
        }, 1500).unref?.();
      }

      aaiWs.on("open", () => {
        // ponytail: stored agent already has pcmu formats (see createAssemblyAgent)
        const sessionUpdate = {
          type: "session.update",
          session: {
            agent_id: agent.assemblyAgentId!,
          },
        };
        aaiWs.send(JSON.stringify(sessionUpdate));
      });

      aaiWs.on("message", (data) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data.toString()) as Record<string, unknown>;
        } catch {
          return;
        }
        const t = String(msg.type ?? "");
        if (t === "session.ready") {
          aaiReady = true;
          for (const s of pendingQueue) aaiWs.send(s);
          pendingQueue.length = 0;
          app.log.info({ callId, sessionId: msg.session_id, maxDurationSeconds: (agent as { maxDurationSeconds?: number }).maxDurationSeconds }, "AAI session.ready");
          // auto end after maxDurationSeconds (60-10800, default 180)
          const maxDur = Number((agent as { maxDurationSeconds?: number }).maxDurationSeconds ?? 180);
          if (maxDur >= 60 && maxDur <= 10800) {
            clearMaxDurationTimer();
            maxDurationTimer = setTimeout(() => {
              app.log.info({ callId, maxDur }, "maxDuration reached -> teardown");
              teardown("max-duration");
            }, maxDur * 1000);
          }
        } else if (t === "tool.call") {
          const name = String((msg as { name?: string }).name ?? "");
          const callIdTool = String((msg as { call_id?: string }).call_id ?? (msg as { callId?: string }).callId ?? "");
          const args = (msg as { arguments?: unknown }).arguments ?? {};
          app.log.info({ callId, name, args }, "AAI tool.call");
          if (name === "end_call") {
            // send result now (latest docs: no reply.done wait), hang up after the
            // goodbye reply finishes — reply.done handler calls teardown.
            if (callIdTool) {
              sendToAai({ type: "tool.result", call_id: callIdTool, result: JSON.stringify({ status: "ok" }) });
            }
            pendingEndCall = callIdTool || "end_call";
            clearGoodbyeTimer();
            goodbyeTimer = setTimeout(() => {
              app.log.warn({ callId }, "goodbye reply.done never arrived -> forced teardown");
              teardown("end_call-timeout");
            }, 12000);
            markCompleted();
          } else {
            // unknown tool — reply with error to avoid hanging
            if (callIdTool) sendToAai({ type: "tool.result", call_id: callIdTool, result: JSON.stringify({ error: "unknown tool" }), is_error: true } as unknown);
          }
        } else if (t === "transcript.user") {
          app.log.info({ callId, text: String((msg as { text?: string }).text ?? "").slice(0, 160) }, "AAI transcript.user");
        } else if (t === "reply.started") {
          app.log.info({ callId }, "AAI reply.started");
        } else if (t === "reply.done") {
          // end_call grace: let the agent speak its goodbye, then hang up.
          app.log.info({ callId, status: String((msg as { status?: string }).status ?? "completed") }, "AAI reply.done");
          if (pendingEndCall) {
            pendingEndCall = null;
            teardown("end_call");
          }
        } else if (t === "reply.audio") {
          // forward to Twilio: { event: "media", media: { payload: base64 } }
          const b64 = String((msg as { data?: string }).data ?? (msg as { audio?: string }).audio ?? "");
          if (b64 && twilioStreamSid) {
            outboundChunks++;
            socket.send(
              JSON.stringify({
                event: "media",
                streamSid: twilioStreamSid,
                media: { payload: b64 },
              })
            );
          }
        } else if (t === "input.speech.started") {
          // barge-in: clear Twilio playback
          if (twilioStreamSid) {
            socket.send(JSON.stringify({ event: "clear", streamSid: twilioStreamSid }));
          }
        } else if (t === "session.ended") {
          clearMaxDurationTimer();
          clearGoodbyeTimer();
          ending = true;
          app.log.info({ callId, msg }, "AAI session.ended");
          hangupPstn("session.ended");
          prisma.call
            .update({ where: { id: callId }, data: { status: "completed", assemblySessionId: String((msg as { session_id?: string }).session_id ?? "") } })
            .catch(() => {});
          try {
            socket.close();
          } catch {}
          try {
            aaiWs.close();
          } catch {}
        } else if (t === "session.error") {
          app.log.error({ callId, msg }, "AAI session.error");
        }
        // other events: transcript.user, transcript.agent, reply.done etc — not needed for audio relay, but could log
      });

      aaiWs.on("close", () => {
        app.log.info({ callId }, "AAI ws closed");
        teardown("aai-close");
      });

      aaiWs.on("error", (err) => {
        app.log.error(err, "AAI ws error");
        teardown("aai-error");
      });

      // Apply start info (query case: start arrived after setup; lazy case: before).
      // Twilio socket events are demuxed at the top; the bridge exposes hooks.
      hookApi = {
        onStart() {
          if (pendingStartInfo?.streamSid) twilioStreamSid = pendingStartInfo.streamSid;
          if (pendingStartInfo?.callSid) {
            twilioCallSid = pendingStartInfo.callSid;
            if (callId) {
              prisma.call.update({ where: { id: callId }, data: { twilioCallSid: pendingStartInfo.callSid } }).catch(() => {});
            }
          }
          pendingStartInfo = null;
        },
        onMedia(payload: string) {
          // relay to AAI as input.audio {audio: payload}
          inboundFrames++;
          if (inboundFrames === 1 || inboundFrames % 500 === 0) {
            app.log.info({ callId, inboundFrames }, "inbound Twilio media flowing");
          }
          sendToAai({ type: "input.audio", audio: payload });
        },
        onStop() {
          // Twilio hung up first — graceful end, wait for session.ended via teardown.
          teardown("twilio-stop");
        },
        onClose() {
          teardown("twilio-close");
        },
      };
      hookApi.onStart();

      // replay media buffered before setup + stop that arrived early
      for (const payload of earlyMedia.splice(0)) {
        inboundFrames++;
        sendToAai({ type: "input.audio", audio: payload });
      }
      if (pendingStop) {
        pendingStop = false;
        hookApi.onStop();
      }
    }

    void ensureSetup();
  });

  // Simple calls list for dashboard (inbound analytics placeholder)
  app.get("/api/calls", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    let direction: DirectionFilter;
    try {
      direction = parseDirectionParam(url.searchParams.get("direction"));
    } catch {
      return reply.code(400).send({ error: "invalid direction (expected inbound|outbound)", code: "invalid_direction" });
    }
    const agentId = url.searchParams.get("agentId");
    const where: Record<string, unknown> = { userId: req.userId! };
    if (agentId) where.agentId = agentId;
    if (direction !== "all") where.direction = direction;
    const calls = await prisma.call.findMany({ where: where as never, orderBy: { createdAt: "desc" }, take: 50, include: { agent: { select: { name: true } } } });
    // ponytail: self-healing NULL costs without queues — next dashboard read
    // refills them in background; response never waits for Twilio.
    for (const c of calls) {
      if (c.twilioCallSid && shouldBackfillCost(c, Date.now())) {
        backfillCallCost(c.id, c.twilioCallSid, 0);
      }
    }
    return { calls };
  });

  app.get("/api/calls/:id/recording", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const call = await prisma.call.findFirst({ where: { id, userId: req.userId! } });
    if (!call?.twilioRecordingSid) return reply.code(404).send({ error: "no recording for this call", code: "no_recording" });
    const creds = await resolveCredsForCall(call.id, config);
    if (!creds) return reply.code(409).send({ error: "twilio account missing", code: "twilio_account_missing" });
    try {
      const { bytes, contentType } = await fetchRecordingMedia(
        config, creds.accountSid, creds.authToken, call.twilioRecordingSid,
      );
      // ponytail: <audio> loads cross-site (Pages -> Railway); helmet's
      // CORP same-origin default makes the browser block 200 OK responses.
      return reply.header("content-type", contentType).header("content-disposition", "inline").header("cross-origin-resource-policy", "cross-origin").send(Buffer.from(bytes));
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      const m = mapRecordingProxyError(status);
      return reply.code(m.http).send({ error: m.message, code: m.code });
    }
  });

  app.delete("/api/calls/:id/recording", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const call = await prisma.call.findFirst({ where: { id, userId: req.userId! } });
    if (!call) return reply.code(404).send({ error: "not found", code: "not_found" });
    if (!call.twilioRecordingSid) return { ok: true, alreadyDeleted: true };
    const creds = await resolveCredsForCall(call.id, config);
    if (!creds) return reply.code(409).send({ error: "twilio account missing", code: "twilio_account_missing" });
    try {
      await deleteTwilioRecording(config, creds.accountSid, creds.authToken, call.twilioRecordingSid);
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      return reply.code(502).send({ error: "Twilio delete failed: " + String((e as Error).message), code: "twilio_delete_failed", twilioStatus: status });
    }
    await prisma.call.update({ where: { id }, data: { twilioRecordingSid: null, audioUrlTransient: null } });
    return { ok: true };
  });

  app.delete("/api/calls/:id/transcript", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const call = await prisma.call.findFirst({ where: { id, userId: req.userId! } });
    if (!call) return reply.code(404).send({ error: "not found", code: "not_found" });
    if (!call.transcriptText && !call.timelineJson) return { ok: true, alreadyDeleted: true };
    // ponytail: timelineJson is Json? — Prisma.DbNull clears it (undefined would be a no-op).
    await prisma.call.update({ where: { id }, data: { transcriptText: null, timelineJson: Prisma.DbNull } });
    return { ok: true };
  });

  app.post("/api/calls/bulk-delete", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const body = (req.body ?? {}) as { ids?: unknown };
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || !ids.every((id) => typeof id === "string" && id.length > 0)) {
      return reply.code(400).send({ error: "ids must be 1-100 non-empty strings", code: "invalid_ids" });
    }
    const uniqueIds = [...new Set(ids as string[])].slice(0, 100);
    const calls = await prisma.call.findMany({ where: { id: { in: uniqueIds }, userId: req.userId! } });
    const foundIds = new Set(calls.map((c) => c.id));
    const skipped = uniqueIds.filter((id) => !foundIds.has(id));
    const warnings: Array<{ id: string; step: string; message: string }> = [];
    // ponytail: DB delete is unconditional (user decision) — Twilio errors become warnings, never 502.
    // Transcripts are Voice v3 (no DELETE endpoint — verified in Twilio spec), so local
    // transcriptText/timelineJson die with the row; only the Recording is removed remotely.
    // ponytail: chunked-parallel deletes (5 at a time) — sequential await was 10-40s for 50 rows.
    // ponytail: creds resolved per-call (numbers may live on different subaccounts).
    const withRecording = calls.filter((c) => c.twilioRecordingSid);
    for (let i = 0; i < withRecording.length; i += 5) {
      const chunk = withRecording.slice(i, i + 5);
      const settled = await Promise.allSettled(
        chunk.map(async (call) => {
          const creds = await resolveCredsForCall(call.id, config);
          if (!creds) throw new Error("twilio account unavailable — remote recording kept");
          await deleteTwilioRecording(config, creds.accountSid, creds.authToken, call.twilioRecordingSid!);
        }),
      );
      settled.forEach((r, j) => {
        if (r.status === "rejected") {
          warnings.push({ id: chunk[j].id, step: "recording", message: String((r.reason as Error)?.message ?? r.reason).slice(0, 200) });
        }
      });
    }
    const del = await prisma.call.deleteMany({ where: { id: { in: [...foundIds] }, userId: req.userId! } });
    return { deleted: del.count, ids: [...foundIds], warnings, skipped };
  });
};
