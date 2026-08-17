import { createHmac, timingSafeEqual } from "node:crypto";

// Session token: base64url(payload).base64url(hmac-sha256)
// payload = { userId, exp } (exp = unix seconds)

interface SessionPayload {
  userId: string;
  exp: number;
}

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

function sign(payload: SessionPayload, secret: string): string {
  const body = b64url(Buffer.from(JSON.stringify(payload)));
  const mac = createHmac("sha256", secret).update(body).digest();
  return `${body}.${b64url(mac)}`;
}

export function signSession(
  payload: { userId: string },
  secret: string,
  ttlSeconds: number
): string {
  return sign({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds }, secret);
}

export function verifySession(token: string, secret: string): SessionPayload {
  const [body, mac] = token.split(".");
  if (!body || !mac) throw new Error("invalid session token");

  const expected = createHmac("sha256", secret).update(body).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(mac, "base64url");
  } catch {
    throw new Error("invalid session token");
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error("invalid session signature");
  }

  const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as SessionPayload;
  if (!payload.userId || typeof payload.exp !== "number") {
    throw new Error("invalid session payload");
  }
  if (payload.exp < Math.floor(Date.now() / 1000)) {
    throw new Error("session expired");
  }
  return payload;
}
