import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { findIncomingPhoneNumber, updateIncomingPhoneNumber } from "../twilio/client.js";
import { buildVoiceUrl, buildStatusUrl } from "../twilio/webhooks.js";

// Callmax pool (Stage B): list + race-safe assign (1 number = 1 tenant) + carrier
// forward codes for the wizard. Release happens in DELETE /api/phone-numbers/:id.
export const saasNumbersRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  app.get("/api/saas-numbers", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const pool = await prisma.saasNumber.findMany({ orderBy: { createdAt: "asc" } });
    return {
      pool: pool.map((s) => ({
        id: s.id, phoneNumber: s.phoneNumber, label: s.label, status: s.status,
        mine: s.assignedUserId === req.userId,
      })),
    };
  });

  app.post("/api/saas-numbers/:id/assign", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const cm = config.callmaxTwilio ?? { accountSid: "", authToken: "" };
    if (!cm.accountSid || !cm.authToken) {
      return reply.code(400).send({ code: "pool_not_configured", error: "Callmax pool is not configured" });
    }
    const sn = await prisma.saasNumber.findUnique({ where: { id } });
    if (!sn) return reply.code(404).send({ error: "not found" });

    // ponytail: race-safe reservation — free for anyone or already-mine (idempotent re-choose).
    const reserved = await prisma.saasNumber.updateMany({
      where: { id, OR: [{ status: "free" }, { status: "assigned", assignedUserId: req.userId! }] },
      data: { status: "assigned", assignedUserId: req.userId! },
    });
    if (reserved.count === 0) return reply.code(409).send({ code: "taken", error: "Number already taken" });
    const release = () => prisma.saasNumber.update({ where: { id }, data: { status: "free", assignedUserId: null } });

    // Second choice of the same pool number by the same tenant: reuse the row.
    const own = await prisma.phoneNumber.findFirst({ where: { userId: req.userId!, phoneNumber: sn.phoneNumber } });
    if (own) return { phoneNumberId: own.id, reused: true };

    // Number must live in the callmax Twilio account — reuse the standard add flow.
    let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
    try {
      remote = await findIncomingPhoneNumber(config, cm.accountSid, cm.authToken, sn.phoneNumber);
    } catch (e) {
      await release();
      return reply.code(502).send({ code: "twilio_error", error: (e as Error).message });
    }
    if (!remote) {
      await release();
      return reply.code(400).send({ code: "not_in_account", error: "Number not found in the callmax Twilio account" });
    }
    try {
      await updateIncomingPhoneNumber(config, cm.accountSid, cm.authToken, remote.sid, {
        voiceUrl: buildVoiceUrl(config), statusCallback: buildStatusUrl(config), voiceCallerIdLookup: false,
      });
    } catch (e) {
      await release();
      return reply.code(502).send({ code: "twilio_error", error: (e as Error).message });
    }
    try {
      const created = await prisma.phoneNumber.create({
        data: {
          userId: req.userId!, source: "callmax", saasNumberId: sn.id, phoneNumber: sn.phoneNumber,
          twilioSid: remote.sid, friendlyName: remote.friendlyName, status: "active", callerNameLookup: false,
        },
      });
      return { phoneNumberId: created.id, reused: false };
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") {
        // A concurrent assign by the same tenant may have won the create race.
        // Re-read our own row before giving up — the pool number is live and
        // must not be released back to the pool.
        const own = await prisma.phoneNumber.findFirst({
          where: { userId: req.userId!, phoneNumber: sn.phoneNumber },
        });
        if (own) return { phoneNumberId: own.id, reused: true };
        await release();
        return reply.code(409).send({ code: "duplicate", error: "Number already in your list" });
      }
      throw e;
    }
  });

  app.get("/api/carrier-codes", { preHandler: authGuard({ secret: config.sessionSecret }) }, async () => {
    const rows = await prisma.carrierForwardCode.findMany({ orderBy: { carrier: "asc" } });
    return {
      carriers: rows.map((c) => ({ carrier: c.carrier, codes: c.codes, instructions: c.instructions })),
    };
  });
};
