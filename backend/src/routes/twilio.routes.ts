import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { encrypt, last4 } from "../utils/crypto.js";

const E164 = /^\+[1-9]\d{7,14}$/;
const AC_SID = /^AC[a-f0-9]{32}$/;

function isE164(v: string): boolean {
  return E164.test(v.trim());
}

export const twilioRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  // Twilio account
  app.get("/api/twilio-account", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req) => {
    const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });
    if (!acc) return { account: null };
    return { account: { id: acc.id, accountSid: acc.accountSid, last4: acc.authTokenLast4, label: acc.label, createdAt: acc.createdAt } };
  });

  app.post("/api/twilio-account", { preHandler: authGuard({ secret: config.sessionSecret }) }, async (req, reply) => {
    const { accountSid, authToken, label } = req.body as { accountSid?: string; authToken?: string; label?: string };
    if (!accountSid || !authToken) return reply.code(400).send({ error: "accountSid and authToken required" });
    const sid = accountSid.trim();
    if (!AC_SID.test(sid)) return reply.code(400).send({ error: "accountSid must be AC + 32 hex chars" });
    if (authToken.trim().length < 10) return reply.code(400).send({ error: "authToken too short" });

    const enc = encrypt(authToken.trim(), config.sessionSecret);
    const l4 = last4(authToken.trim());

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
    const body = req.body as { phoneNumbers?: string | string[]; phoneNumber?: string; friendlyName?: string };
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

    const invalid = cleaned.filter((n) => !isE164(n));
    if (invalid.length) return reply.code(400).send({ error: `invalid E.164: ${invalid.join(", ")}` });

    const acc = await prisma.twilioAccount.findUnique({ where: { userId: req.userId! } });

    const results: unknown[] = [];
    for (const num of cleaned) {
      const existing = await prisma.phoneNumber.findFirst({ where: { userId: req.userId!, phoneNumber: num } });
      if (existing) {
        results.push(existing);
        continue;
      }
      // ponytail: no live Twilio validation in stage 2 preview — format check only.
      // To add live: fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(num)}`)
      // with Basic auth sid:token. Do after frontend stable.
      const created = await prisma.phoneNumber.create({
        data: {
          userId: req.userId!,
          twilioAccountId: acc?.id ?? null,
          phoneNumber: num,
          friendlyName: body.friendlyName?.trim() || null,
          status: "active",
        },
      });
      results.push(created);
    }
    return { phoneNumbers: results };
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
