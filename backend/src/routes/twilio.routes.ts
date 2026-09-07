import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { encrypt, last4, decrypt } from "../utils/crypto.js";
import { findIncomingPhoneNumber, updateIncomingPhoneNumber, TwilioApiError } from "../twilio/client.js";
import { buildVoiceUrl, buildStatusUrl, isForeignWebhook } from "../twilio/webhooks.js";
import {
  ValidationError,
  isE164,
  validateAccountSid,
  validateAuthToken,
  liveCheckTwilioCreds,
} from "../validators/twilio.js";

// ponytail: 50ms pacing between bulk Twilio requests to avoid 429
function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

export const twilioRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  // Twilio account
  app.get("/api/twilio-account", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
    if (!acc) return { account: null };
    return { account: { id: acc.id, accountSid: acc.accountSid, last4: acc.authTokenLast4, label: acc.label, createdAt: acc.createdAt } };
  });

  app.post("/api/twilio-account", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { accountSid, authToken, label } = req.body as { accountSid?: string; authToken?: string; label?: string };

    let sid: string;
    let token: string;
    try {
      sid = validateAccountSid(accountSid);
      token = validateAuthToken(authToken);
    } catch (e) {
      const err = e as ValidationError;
      return reply.code(400).send({ error: err.message, field: err.field, code: err.code });
    }

    try {
      await liveCheckTwilioCreds(config.twilioApiBase, sid, token);
    } catch (e) {
      const err = e as ValidationError;
      return reply.code(400).send({ error: err.message, field: err.field, code: err.code });
    }

    const enc = encrypt(token, config.sessionSecret);
    const l4 = last4(token);

    const acc = await prisma.twilioAccount.upsert({
      where: { userId: req.userId! },
      update: { accountSid: sid, authTokenEnc: enc, authTokenLast4: l4, label: label?.trim() || null },
      create: { userId: req.userId!, accountSid: sid, authTokenEnc: enc, authTokenLast4: l4, label: label?.trim() || null },
    });
    return { account: { id: acc.id, accountSid: acc.accountSid, last4: acc.authTokenLast4 } };
  });

  app.delete("/api/twilio-account", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    await prisma.twilioAccount.deleteMany({ where: { userId: req.userId! } });
    // ponytail: phoneNumbers keep twilioAccountId null via SetNull, don't delete numbers
    return { ok: true };
  });

  // Phone numbers
  app.get("/api/phone-numbers", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const list = await prisma.phoneNumber.findMany({ where: { userId: req.userId! }, orderBy: { createdAt: "asc" } });
    return { phoneNumbers: list };
  });

  app.post("/api/phone-numbers", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const body = req.body as { phoneNumbers?: string | string[]; phoneNumber?: string; friendlyName?: string; callerNameLookup?: boolean };
    let rawList: string[] = [];
    if (Array.isArray(body.phoneNumbers)) rawList = body.phoneNumbers;
    else if (typeof body.phoneNumbers === "string") rawList = body.phoneNumbers.split(/[\n,]+/);
    else if (body.phoneNumber) rawList = [body.phoneNumber];
    else return reply.code(400).send({ error: "phoneNumbers required (string textarea or array)" });

    const cleaned = rawList
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.replace(/\s+/g, ""));

    if (cleaned.length === 0) return reply.code(400).send({ error: "no numbers" });
    if (cleaned.length > 50) return reply.code(400).send({ error: "max 50 numbers per request" });

    const invalid: string[] = [];
    for (const n of cleaned) {
      if (!isE164(n)) invalid.push(n);
    }
    if (invalid.length) return reply.code(400).send({ error: "invalid E.164", invalid, code: "invalid_e164" });

    const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
    if (!acc) return reply.code(400).send({ error: "connect Twilio first (POST /api/twilio-account)" });

    const authToken = decrypt(acc.authTokenEnc, config.sessionSecret);
    const voiceUrl = buildVoiceUrl(config);
    const statusUrl = buildStatusUrl(config);
    const callerNameLookup = Boolean(body.callerNameLookup);

    type ResultItem = {
      phoneNumber: string;
      status: "ok" | "skipped_duplicate" | "not_in_account" | "foreign_webhook" | "twilio_error";
      pn?: string;
      currentVoiceUrl?: string;
      error?: string;
    };
    const results: ResultItem[] = [];

    // ponytail: explicit DB validation stage — one query for the whole batch, before any Twilio calls.
    // Numbers the user already has are reported as skipped_duplicate and never re-saved.
    const batch = [...new Set(cleaned)]; // dedupe within the request, preserve order
    const alreadySaved = await prisma.phoneNumber.findMany({
      where: { userId: req.userId!, phoneNumber: { in: batch } },
      select: { phoneNumber: true, twilioSid: true },
    });
    const alreadySet = new Map(alreadySaved.map((r) => [r.phoneNumber, r.twilioSid ?? undefined]));
    for (const num of cleaned) {
      if (alreadySet.has(num)) {
        results.push({ phoneNumber: num, status: "skipped_duplicate", pn: alreadySet.get(num) });
      }
    }
    const fresh = batch.filter((n) => !alreadySet.has(n));

    for (let i = 0; i < fresh.length; i++) {
      if (i > 0) await sleep(50); // ponytail: pace to avoid Twilio 429 on bulk
      const num = fresh[i];

      let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
      try { remote = await findIncomingPhoneNumber(config, acc.accountSid, authToken, num); }
      catch (e) {
        const err = e as TwilioApiError;
        req.log.warn({ num, status: err.status, msg: err.message }, "twilio find failed");
        results.push({ phoneNumber: num, status: "twilio_error", error: err.message });
        continue;
      }
      if (!remote) { results.push({ phoneNumber: num, status: "not_in_account" }); continue; }

      if (isForeignWebhook(remote.voiceUrl, config)) {
        try {
          await prisma.phoneNumber.create({
            data: { userId: req.userId!, twilioAccountId: acc.id, phoneNumber: num, twilioSid: remote.sid, friendlyName: remote.friendlyName, status: "active", callerNameLookup: false },
          });
        } catch (e) {
          // ponytail: race (double submit / two tabs) hits @@unique([userId, phoneNumber]) — report as duplicate, not 500
          if ((e as { code?: string }).code === "P2002") { results.push({ phoneNumber: num, status: "skipped_duplicate", pn: remote.sid }); continue; }
          throw e;
        }
        results.push({ phoneNumber: num, status: "foreign_webhook", pn: remote.sid, currentVoiceUrl: remote.voiceUrl ?? undefined });
        continue;
      }

      try {
        await updateIncomingPhoneNumber(config, acc.accountSid, authToken, remote.sid, {
          voiceUrl, statusCallback: statusUrl, voiceCallerIdLookup: callerNameLookup,
        });
      } catch (e) {
        const err = e as TwilioApiError;
        results.push({ phoneNumber: num, status: "twilio_error", pn: remote.sid, error: err.message });
        continue;
      }
      try {
        await prisma.phoneNumber.create({
          data: { userId: req.userId!, twilioAccountId: acc.id, phoneNumber: num, twilioSid: remote.sid, friendlyName: remote.friendlyName, status: "active", callerNameLookup },
        });
      } catch (e) {
        // ponytail: same race as above — duplicate, not 500
        if ((e as { code?: string }).code === "P2002") { results.push({ phoneNumber: num, status: "skipped_duplicate", pn: remote.sid }); continue; }
        throw e;
      }
      results.push({ phoneNumber: num, status: "ok", pn: remote.sid });
    }

    const hasErrors = results.some((r) => r.status === "twilio_error" || r.status === "not_in_account");
    return reply.code(hasErrors ? 207 : 200).send({ results });
  });

  // Reconfigure webhooks for an existing number (no force — will 409 if foreign webhook)
  app.post("/api/phone-numbers/:id/reconfigure", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const pn = await prisma.phoneNumber.findFirst({ where: { id, userId: req.userId! } });
    if (!pn) return reply.code(404).send({ error: "not found" });
    if (!pn.twilioSid) return reply.code(400).send({ error: "phone number not yet linked to Twilio PN — re-add it instead" });
    const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
    if (!acc) return reply.code(400).send({ error: "twilio not connected" });
    const authToken = decrypt(acc.authTokenEnc, config.sessionSecret);

    let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
    try { remote = await findIncomingPhoneNumber(config, acc.accountSid, authToken, pn.phoneNumber); }
    catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
    if (!remote) return reply.code(404).send({ error: "phone number not present in Twilio account" });

    if (isForeignWebhook(remote.voiceUrl, config)) {
      return reply.code(409).send({ error: "foreign_webhook", currentVoiceUrl: remote.voiceUrl });
    }
    try {
      await updateIncomingPhoneNumber(config, acc.accountSid, authToken, pn.twilioSid, {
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
    const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
    if (!acc) return reply.code(400).send({ error: "twilio not connected" });
    const authToken = decrypt(acc.authTokenEnc, config.sessionSecret);

    let remote: Awaited<ReturnType<typeof findIncomingPhoneNumber>>;
    try { remote = await findIncomingPhoneNumber(config, acc.accountSid, authToken, pn.phoneNumber); }
    catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
    if (!remote) return reply.code(404).send({ error: "phone number not present in Twilio account" });

    try {
      await updateIncomingPhoneNumber(config, acc.accountSid, authToken, pn.twilioSid, {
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
      const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
      if (acc) {
        const authToken = decrypt(acc.authTokenEnc, config.sessionSecret);
        try {
          await updateIncomingPhoneNumber(config, acc.accountSid, authToken, pn.twilioSid, {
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
    await prisma.phoneNumber.delete({ where: { id } });
    return { ok: true };
  });
};
