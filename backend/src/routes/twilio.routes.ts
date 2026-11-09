import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { encrypt, last4 } from "../utils/crypto.js";
import { findIncomingPhoneNumber, updateIncomingPhoneNumber, TwilioApiError } from "../twilio/client.js";
import { buildVoiceUrl, buildStatusUrl, isForeignWebhook } from "../twilio/webhooks.js";
import { resolveCredsForNumber } from "../twilio/resolveCreds.js";
import {
  ValidationError,
  normalizeE164,
  validateAccountSid,
  validateAuthToken,
  liveCheckTwilioCreds,
} from "../validators/twilio.js";

// ponytail: SID never leaves the server in full — mask matches frontend slice(0,6) style.
function maskAccountSid(sid: string): string {
  return `${sid.slice(0, 6)}…****`;
}

export const twilioRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  // Twilio account — legacy-read only; creds are now per-number (POST single-add).
  app.get("/api/twilio-account", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const accounts = await prisma.twilioAccount.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: "asc" } });
    return {
      account: null,
      accounts: accounts.map((a) => ({ id: a.id, accountSid: a.accountSid, last4: a.authTokenLast4, label: a.label, createdAt: a.createdAt })),
    };
  });

  app.post("/api/twilio-account", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (_req, reply) => {
    return reply.code(410).send({ code: "deprecated", error: "Credentials are now per-number" });
  });

  app.delete("/api/twilio-account", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (_req, reply) => {
    return reply.code(410).send({ code: "deprecated", error: "Credentials are now per-number" });
  });

  // Phone numbers
  app.get("/api/phone-numbers", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const list = await prisma.phoneNumber.findMany({
      where: { userId: req.userId! }, orderBy: { createdAt: "asc" }, include: { twilioAccount: true },
    });
    return {
      phoneNumbers: list.map((pn) => ({
        id: pn.id, phoneNumber: pn.phoneNumber, friendlyName: pn.friendlyName,
        status: pn.status, twilioSid: pn.twilioSid, callerNameLookup: pn.callerNameLookup,
        source: pn.source, saasNumberId: pn.saasNumberId,
        account: pn.twilioAccount
          ? { accountSidMasked: maskAccountSid(pn.twilioAccount.accountSid), last4: pn.twilioAccount.authTokenLast4, label: pn.twilioAccount.label }
          : null,
      })),
    };
  });

  app.post("/api/phone-numbers", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const body = req.body as {
      phoneNumber?: string; accountSid?: string; authToken?: string;
      label?: string; callerNameLookup?: boolean; phoneNumbers?: string | string[];
    };
    // ponytail: skew window — old frontend posts bulk textarea without creds; fail readably, not 500.
    if (body.phoneNumbers !== undefined) {
      return reply.code(400).send({ code: "use_single_add", error: "Add one number with its Account SID and Auth Token" });
    }

    let e164: string;
    let sid: string;
    let token: string;
    try {
      e164 = normalizeE164(typeof body.phoneNumber === "string" ? body.phoneNumber.trim() : "");
      sid = validateAccountSid(body.accountSid);
      token = validateAuthToken(body.authToken);
    } catch (e) {
      const err = e as ValidationError;
      return reply.code(400).send({ error: err.message, field: err.field, code: err.code });
    }

    // ponytail: duplicate pre-check before any Twilio call; a draft ClientTwilioNumber
    // row (created by agent save) is upgradable instead of 409.
    const existing = await prisma.phoneNumber.findFirst({ where: { userId: req.userId!, phoneNumber: e164 } });
    if (existing && existing.twilioSid) return reply.code(409).send({ code: "duplicate", error: "Number already in your list" });
    if (existing && (existing.source === "callmax" || existing.source === "ClientRealNumber")) {
      return reply.code(409).send({ code: "duplicate", error: "Number already in your list" });
    }

    try {
      await liveCheckTwilioCreds(config.twilioApiBase, sid, token);
    } catch (e) {
      const err = e as ValidationError;
      // ponytail: Twilio won't say which of SID/token is wrong — surface 401, never which one.
      if (err.code === "invalid_credentials") {
        return reply.code(401).send({ error: err.message, field: err.field, code: err.code });
      }
      return reply.code(502).send({ error: err.message, field: err.field, code: err.code });
    }

    let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
    try {
      remote = await findIncomingPhoneNumber(config, sid, token, e164);
    } catch (e) {
      const err = e as TwilioApiError;
      return reply.code(502).send({ code: "twilio_error", error: err.message });
    }
    if (!remote) {
      return reply.code(400).send({ code: "not_in_account", error: "Number not found in this Twilio account", field: "phoneNumber" });
    }

    // ponytail: upsert ONLY after liveCheck+find succeed — a wrong token must never overwrite a good one.
    const label = body.label?.trim() || undefined;
    const acc = await prisma.twilioAccount.upsert({
      where: { userId_accountSid: { userId: req.userId!, accountSid: sid } },
      update: { authTokenEnc: encrypt(token, config.sessionSecret), authTokenLast4: last4(token), ...(label !== undefined ? { label } : {}) },
      create: { userId: req.userId!, accountSid: sid, authTokenEnc: encrypt(token, config.sessionSecret), authTokenLast4: last4(token), label: label ?? null },
    });

    const callerNameLookup = Boolean(body.callerNameLookup);
    const remoteSid = remote.sid;
    const remoteFriendlyName = remote.friendlyName;

    // Upgrade a draft ClientTwilioNumber row when it exists, otherwise create.
    // P2002 race: agent save may create the draft between pre-check and create.
    async function connect(callerName: boolean): Promise<string | null> {
      const data = {
        twilioAccountId: acc.id,
        twilioSid: remoteSid,
        friendlyName: remoteFriendlyName,
        status: "active",
        callerNameLookup: callerName,
      };
      if (existing) {
        const updated = await prisma.phoneNumber.update({ where: { id: existing.id }, data });
        return updated.id;
      }
      try {
        const created = await prisma.phoneNumber.create({
          data: { userId: req.userId!, phoneNumber: e164, ...data },
        });
        return created.id;
      } catch (e) {
        if ((e as { code?: string }).code === "P2002") {
          const raced = await prisma.phoneNumber.findFirst({ where: { userId: req.userId!, phoneNumber: e164 } });
          if (raced && !raced.twilioSid && raced.source === "ClientTwilioNumber") {
            const updated = await prisma.phoneNumber.update({ where: { id: raced.id }, data });
            return updated.id;
          }
          return null;
        }
        throw e;
      }
    }

    if (isForeignWebhook(remote.voiceUrl, config)) {
      const id = await connect(false);
      if (!id) return reply.code(409).send({ code: "duplicate", error: "Number already in your list" });
      return { result: { id, phoneNumber: e164, twilioSid: remoteSid, accountSidMasked: maskAccountSid(sid), status: "foreign_webhook" } };
    }

    try {
      await updateIncomingPhoneNumber(config, sid, token, remoteSid, {
        voiceUrl: buildVoiceUrl(config), statusCallback: buildStatusUrl(config), voiceCallerIdLookup: callerNameLookup,
      });
    } catch (e) {
      return reply.code(502).send({ code: "twilio_error", error: (e as Error).message });
    }
    const id = await connect(callerNameLookup);
    if (!id) return reply.code(409).send({ code: "duplicate", error: "Number already in your list" });
    return { result: { id, phoneNumber: e164, twilioSid: remoteSid, accountSidMasked: maskAccountSid(sid), status: "ok" } };
  });

  // Reconfigure webhooks for an existing number (no force — will 409 if foreign webhook)
  app.post("/api/phone-numbers/:id/reconfigure", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const pn = await prisma.phoneNumber.findFirst({ where: { id, userId: req.userId! } });
    if (!pn) return reply.code(404).send({ error: "not found" });
    if (!pn.twilioSid) return reply.code(400).send({ error: "phone number not yet linked to Twilio PN — re-add it instead" });
    const creds = await resolveCredsForNumber(pn.id, config);
    if (!creds) return reply.code(400).send({ error: "twilio not connected" });
    const { accountSid, authToken } = creds;

    let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
    try { remote = await findIncomingPhoneNumber(config, accountSid, authToken, pn.phoneNumber); }
    catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
    if (!remote) return reply.code(404).send({ error: "phone number not present in Twilio account" });

    if (isForeignWebhook(remote.voiceUrl, config)) {
      return reply.code(409).send({ error: "foreign_webhook", currentVoiceUrl: remote.voiceUrl });
    }
    try {
      await updateIncomingPhoneNumber(config, accountSid, authToken, pn.twilioSid, {
        voiceUrl: buildVoiceUrl(config), statusCallback: buildStatusUrl(config),
        voiceCallerIdLookup: pn.callerNameLookup,
      });
    } catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
    return { ok: true, twilioSid: pn.twilioSid, voiceUrl: buildVoiceUrl(config), statusCallback: buildStatusUrl(config), callerNameLookup: pn.callerNameLookup };
  });

  // Override foreign webhook (force = true)
  app.post("/api/phone-numbers/:id/override", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const pn = await prisma.phoneNumber.findFirst({ where: { id, userId: req.userId! } });
    if (!pn) return reply.code(404).send({ error: "not found" });
    if (!pn.twilioSid) return reply.code(400).send({ error: "phone number not yet linked to Twilio PN — re-add it instead" });
    const creds = await resolveCredsForNumber(pn.id, config);
    if (!creds) return reply.code(400).send({ error: "twilio not connected" });
    const { accountSid, authToken } = creds;

    let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
    try { remote = await findIncomingPhoneNumber(config, accountSid, authToken, pn.phoneNumber); }
    catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
    if (!remote) return reply.code(404).send({ error: "phone number not present in Twilio account" });

    try {
      await updateIncomingPhoneNumber(config, accountSid, authToken, pn.twilioSid, {
        voiceUrl: buildVoiceUrl(config), statusCallback: buildStatusUrl(config),
        voiceCallerIdLookup: pn.callerNameLookup,
      });
    } catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
    return { ok: true, twilioSid: pn.twilioSid, voiceUrl: buildVoiceUrl(config), statusCallback: buildStatusUrl(config), callerNameLookup: pn.callerNameLookup };
  });

  // Toggle Caller Name Lookup on a number (+ sync to Twilio)
  app.put("/api/phone-numbers/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const pn = await prisma.phoneNumber.findFirst({ where: { id, userId: req.userId! } });
    if (!pn) return reply.code(404).send({ error: "not found" });
    const body = req.body as { callerNameLookup?: boolean; friendlyName?: string };
    const updates: Record<string, unknown> = {};
    if (body.callerNameLookup !== undefined) updates.callerNameLookup = Boolean(body.callerNameLookup);
    if (body.friendlyName !== undefined) updates.friendlyName = String(body.friendlyName).trim() || null;
    if (Object.keys(updates).length === 0) return reply.code(400).send({ error: "nothing to update" });

    const updated = await prisma.phoneNumber.update({ where: { id }, data: updates });

    if (body.callerNameLookup !== undefined && pn.twilioSid) {
      const creds = await resolveCredsForNumber(pn.id, config);
      if (creds) {
        try {
          await updateIncomingPhoneNumber(config, creds.accountSid, creds.authToken, pn.twilioSid, {
            voiceUrl: buildVoiceUrl(config),
            statusCallback: buildStatusUrl(config),
            voiceCallerIdLookup: updated.callerNameLookup,
          });
        } catch (e) {
          req.log.warn({ id, err: (e as Error).message }, "CallerNameLookup sync to Twilio failed");
        }
      }
    }
    return { phoneNumber: updated };
  });

  app.delete("/api/phone-numbers/:id", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const pn = await prisma.phoneNumber.findFirst({ where: { id, userId: req.userId! } });
    if (!pn) return reply.code(404).send({ error: "not found" });
    // auto-detach from agents (was blocking with 400, now detach to allow one-click delete)
    await prisma.agent.updateMany({ where: { userId: req.userId!, defaultNumberId: id }, data: { defaultNumberId: null } });
    await prisma.agent.updateMany({ where: { userId: req.userId!, reserveNumberId: id }, data: { reserveNumberId: null } });
    if (pn.source === "ClientRealNumber") {
      await prisma.agent.updateMany({ where: { userId: req.userId!, clientNumber: pn.phoneNumber }, data: { clientNumber: null } });
    }
    // Stage B: pool number returns to the pool; the Twilio webhook stays ours — safe "Agent not configured".
    if (pn.saasNumberId) {
      await prisma.saasNumber.update({ where: { id: pn.saasNumberId }, data: { status: "free", assignedUserId: null } });
    }
    await prisma.phoneNumber.delete({ where: { id } });
    return { ok: true };
  });
};
