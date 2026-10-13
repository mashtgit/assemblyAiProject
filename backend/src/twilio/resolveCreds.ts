import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { decrypt } from "../utils/crypto.js";

export interface TwilioCreds {
  accountSid: string;
  authToken: string;
}

function tryDecrypt(authTokenEnc: string, secret: string): string | null {
  try {
    return decrypt(authTokenEnc, secret);
  } catch {
    return null;
  }
}

// ponytail: per-number creds — PhoneNumber owns its TwilioAccount; legacy rows
// with twilioAccountId=null fall back to the user's (first) account.
export async function resolveCredsForNumber(
  phoneNumberId: string,
  cfg: Config,
): Promise<TwilioCreds | null> {
  const pn = await prisma.phoneNumber.findUnique({ where: { id: phoneNumberId } });
  if (!pn) return null;
  if (pn.twilioAccountId) {
    const acc = await prisma.twilioAccount.findUnique({ where: { id: pn.twilioAccountId } });
    if (!acc) return null;
    const authToken = tryDecrypt(acc.authTokenEnc, cfg.sessionSecret);
    if (!authToken) return null;
    return { accountSid: acc.accountSid, authToken };
  }
  const legacy = await prisma.twilioAccount.findFirst({ where: { userId: pn.userId }, orderBy: { createdAt: "asc" } });
  if (!legacy) return null;
  const authToken = tryDecrypt(legacy.authTokenEnc, cfg.sessionSecret);
  if (!authToken) return null;
  return { accountSid: legacy.accountSid, authToken };
}

export async function resolveCredsForCall(
  callId: string,
  cfg: Config,
): Promise<TwilioCreds | null> {
  const call = await prisma.call.findUnique({ where: { id: callId } });
  if (!call) return null;
  if (call.phoneNumberId) return resolveCredsForNumber(call.phoneNumberId, cfg);
  const legacy = await prisma.twilioAccount.findFirst({ where: { userId: call.userId }, orderBy: { createdAt: "asc" } });
  if (!legacy) return null;
  const authToken = tryDecrypt(legacy.authTokenEnc, cfg.sessionSecret);
  if (!authToken) return null;
  return { accountSid: legacy.accountSid, authToken };
}

// Form webhooks carry AccountSid but no user — global lookup, already multi-safe.
export async function lookupAuthTokenByAccountSid(
  accountSid: string,
  cfg: Config,
): Promise<string | null> {
  const acc = await prisma.twilioAccount.findFirst({ where: { accountSid } });
  if (!acc) return null;
  return tryDecrypt(acc.authTokenEnc, cfg.sessionSecret);
}
