import crypto from "node:crypto";

// Twilio request validation: HMAC-SHA1(fullUrl + sorted k+v, authToken) base64.
// Docs: https://www.twilio.com/docs/usage/security#validating-requests
export function computeTwilioSignature(
  fullUrl: string,
  params: Record<string, string>,
  authToken: string,
): string {
  const data = fullUrl + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return crypto.createHmac("sha1", authToken).update(data).digest("base64");
}

export function signaturesEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// Multitenant form-webhook check. Caller resolves the tenant's authToken
// via AccountSid (Twilio always sends it in form webhooks) and passes it here.
// Returns { ok:true } or { ok:false, reason } — caller maps to 403.
export async function verifyTwilioFormWebhook(opts: {
  fullUrl: string;
  params: Record<string, string>;
  signature: string;
  accountSid: string;
  lookupAuthToken: (accountSid: string) => Promise<string | null>;
}): Promise<{ ok: true } | { ok: false; reason: "unknown_account" | "invalid_signature" }> {
  const token = await opts.lookupAuthToken(opts.accountSid);
  if (!token) return { ok: false, reason: "unknown_account" };
  const expected = computeTwilioSignature(opts.fullUrl, opts.params, token);
  if (!opts.signature || !signaturesEqual(opts.signature, expected)) {
    return { ok: false, reason: "invalid_signature" };
  }
  return { ok: true };
}

// JSON-scheme (application/json callbacks, e.g. batch transcription):
// Twilio appends ?bodySHA256=<hex sha256 of raw body> to the callback URL and
// signs HMAC-SHA1(full url with query, no POST params) with the AuthToken.
// https://www.twilio.com/docs/usage/security — "If the Content-Type is
// application-json, don't use the JSON body ... The query parameter
// bodySHA256 will be included in the request."
export function sha256Hex(data: string): string {
  return crypto.createHash("sha256").update(data, "utf8").digest("hex");
}

export function computeTwilioJsonSignature(fullUrlWithQuery: string, authToken: string): string {
  return crypto.createHmac("sha1", authToken).update(fullUrlWithQuery).digest("base64");
}

export function extractBodySha256(fullUrl: string): string | null {
  const q = fullUrl.indexOf("?");
  if (q < 0) return null;
  const params = new URLSearchParams(fullUrl.slice(q + 1));
  return params.get("bodySHA256");
}

// JSON-webhook check. lookupAuthToken resolves the tenant (caller maps
// sourceId -> Call.twilioRecordingSid -> TwilioAccount, since JSON bodies
// carry no AccountSid). Never throws — returns a reason instead.
export async function verifyTwilioJsonWebhook(opts: {
  fullUrl: string;
  rawBody: string;
  signature: string;
  lookupAuthToken: () => Promise<string | null>;
}): Promise<
  | { ok: true; bodySHA256Matches: boolean }
  | { ok: false; reason: "unknown_account" | "invalid_signature" | "lookup_failed" | "body_hash_mismatch" }
> {
  let token: string | null;
  try {
    token = await opts.lookupAuthToken();
  } catch {
    return { ok: false, reason: "lookup_failed" };
  }
  if (!token) return { ok: false, reason: "unknown_account" };
  const expected = computeTwilioJsonSignature(opts.fullUrl, token);
  if (!opts.signature || !signaturesEqual(opts.signature, expected)) {
    return { ok: false, reason: "invalid_signature" };
  }
  const claimed = extractBodySha256(opts.fullUrl);
  if (claimed === null || claimed !== sha256Hex(opts.rawBody)) {
    return { ok: false, reason: "body_hash_mismatch" };
  }
  return { ok: true, bodySHA256Matches: true };
}
