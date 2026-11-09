import { prisma } from "../db/client.js";
import { normalizeE164 } from "../validators/twilio.js";

export const CLIENT_TWILIO_SOURCE = "ClientTwilioNumber";
export const CLIENT_REAL_SOURCE = "ClientRealNumber";

/**
 * Returns the PhoneNumber id for a client's own Twilio number.
 * Creates a draft row (no SID/token) when the number is not saved yet.
 * Never touches pool numbers or the client's real number row.
 */
export async function resolveClientTwilioNumber(userId: string, raw: string): Promise<string> {
  const e164 = normalizeE164(raw); // throws ValidationError
  const existing = await prisma.phoneNumber.findFirst({ where: { userId, phoneNumber: e164 } });

  if (existing) {
    if (existing.source === "callmax" || existing.source === CLIENT_REAL_SOURCE) {
      throw new Error("this number is already used as a Callmax or real number");
    }
    if (existing.source !== CLIENT_TWILIO_SOURCE) {
      await prisma.phoneNumber.update({
        where: { id: existing.id },
        data: { source: CLIENT_TWILIO_SOURCE },
      });
    }
    return existing.id;
  }

  const created = await prisma.phoneNumber.create({
    data: { userId, phoneNumber: e164, source: CLIENT_TWILIO_SOURCE, status: "pending" },
  });
  return created.id;
}

/**
 * Marks the agent's numbers in PhoneNumber.source.
 * Main: the client's real number is an informational row (no Twilio fields).
 * Your Twilio: the linked default number gets ClientTwilioNumber.
 * Pool numbers (callmax) and already-linked Twilio numbers are not overwritten.
 */
export async function syncAgentNumberSources(
  userId: string,
  defaultNumberId: string | null,
  clientNumber: string | null,
): Promise<void> {
  if (clientNumber) {
    const existing = await prisma.phoneNumber.findFirst({
      where: { userId, phoneNumber: clientNumber },
    });
    if (!existing) {
      await prisma.phoneNumber.create({
        data: { userId, phoneNumber: clientNumber, source: CLIENT_REAL_SOURCE, status: "active" },
      });
    } else if (!existing.twilioSid && !existing.saasNumberId) {
      await prisma.phoneNumber.update({
        where: { id: existing.id },
        data: { source: CLIENT_REAL_SOURCE },
      });
    }
    return;
  }

  if (defaultNumberId) {
    await prisma.phoneNumber.updateMany({
      where: {
        id: defaultNumberId,
        userId,
        source: { in: ["own_twilio", CLIENT_TWILIO_SOURCE] },
      },
      data: { source: CLIENT_TWILIO_SOURCE },
    });
  }
}
