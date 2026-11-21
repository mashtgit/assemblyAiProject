import { createHmac, timingSafeEqual } from "node:crypto";

function signature(callId: string, agentId: string, expiresAt: number, secret: string): Buffer {
  return createHmac("sha256", secret)
    .update(`${callId}\n${agentId}\n${expiresAt}`)
    .digest();
}

export function createMediaStreamToken(
  callId: string,
  agentId: string,
  secret: string,
  nowMs = Date.now(),
  ttlSeconds = 4 * 60 * 60,
): string {
  const expiresAt = Math.floor(nowMs / 1000) + ttlSeconds;
  return `${expiresAt}.${signature(callId, agentId, expiresAt, secret).toString("base64url")}`;
}

export function verifyMediaStreamToken(
  token: string,
  callId: string,
  agentId: string,
  secret: string,
  nowMs = Date.now(),
): boolean {
  const [expiresRaw, encoded, extra] = token.split(".");
  if (!expiresRaw || !encoded || extra !== undefined || !/^\d+$/.test(expiresRaw)) return false;
  const expiresAt = Number(expiresRaw);
  if (!Number.isSafeInteger(expiresAt) || nowMs >= expiresAt * 1000) return false;
  let received: Buffer;
  try {
    received = Buffer.from(encoded, "base64url");
  } catch {
    return false;
  }
  const expected = signature(callId, agentId, expiresAt, secret);
  return received.length === expected.length && timingSafeEqual(received, expected);
}
