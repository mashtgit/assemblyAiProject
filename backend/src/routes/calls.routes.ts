import type { FastifyPluginAsync } from "fastify";
import { Prisma } from "@prisma/client";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { parseDirectionParam, type DirectionFilter } from "../twilio/callDetails.js";
import { deleteTwilioRecording, fetchRecordingMedia, mapRecordingProxyError } from "../twilio/client.js";
import { backfillCallCost, shouldBackfillCost } from "../twilio/callBackfill.js";
import { resolveCredsForCall } from "../twilio/resolveCreds.js";

export const callsRoutes: FastifyPluginAsync<{ config: Config }> = async (
  app,
  { config },
) => {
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
        backfillCallCost(c.id, c.twilioCallSid, 0, config, app.log);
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
    // In-progress calls must not be deleted (a live call may be mid-recording);
    // report them separately so the client can retry later.
    const skippedInProgress = calls.filter((c) => c.status === "in-progress").map((c) => c.id);
    const deletable = calls.filter((c) => c.status !== "in-progress");
    const deletedIds = new Set(deletable.map((c) => c.id));
    const warnings: Array<{ id: string; step: string; message: string }> = [];
    // ponytail: DB delete is unconditional (user decision) — Twilio errors become warnings, never 502.
    // Transcripts are Voice v3 (no DELETE endpoint — verified in Twilio spec), so local
    // transcriptText/timelineJson die with the row; only the Recording is removed remotely.
    // ponytail: chunked-parallel deletes (5 at a time) — sequential await was 10-40s for 50 rows.
    // ponytail: creds resolved per-call (numbers may live on different subaccounts).
    const withRecording = deletable.filter((c) => c.twilioRecordingSid);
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
    const del = await prisma.call.deleteMany({ where: { id: { in: [...deletedIds] }, userId: req.userId! } });
    return { deleted: del.count, ids: [...deletedIds], warnings, skipped, skippedInProgress };
  });
};
