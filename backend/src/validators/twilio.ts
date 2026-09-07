// Twilio field validators — format rules (Twilio docs) + live credential check.
// Used by both backend routes and (mirrored) by frontend. Keep these in sync.

export class ValidationError extends Error {
  constructor(
    public field: "accountSid" | "authToken" | "phoneNumber",
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

// Twilio Account SID: "AC" + exactly 32 hex chars = 34 total.
const AC_SID = /^AC[a-fA-F0-9]{32}$/;

// Twilio Auth Token: exactly 32 hex chars, no prefix.
const AUTH_TOKEN = /^[a-fA-F0-9]{32}$/;

// E.164: "+" + non-zero country code digit + 7-15 total digits.
const E164 = /^\+[1-9]\d{6,14}$/;

export function isAccountSid(v: unknown): boolean {
  return typeof v === "string" && AC_SID.test(v);
}

export function isAuthToken(v: unknown): boolean {
  return typeof v === "string" && AUTH_TOKEN.test(v);
}

export function isE164(v: unknown): boolean {
  return typeof v === "string" && E164.test(v);
}

// Strip whitespace, dashes, parens, dots — e.g. "+1 (414) 338-6255" → "+14143386255".
export function normalizeE164(v: string): string {
  if (typeof v !== "string") throw new ValidationError("phoneNumber", "invalid_e164", "Phone number is required");
  const cleaned = v.replace(/[\s\-().]/g, "");
  if (!E164.test(cleaned)) {
    throw new ValidationError("phoneNumber", "invalid_e164", "Phone number is incorrect");
  }
  return cleaned;
}

function trimOrEmpty(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function validateAccountSid(v: unknown): string {
  const s = trimOrEmpty(v);
  if (!s) throw new ValidationError("accountSid", "required", "Account SID is required");
  if (!s.startsWith("AC")) {
    throw new ValidationError("accountSid", "wrong_prefix", `Account SID must start with 'AC' (got: '${truncate(s, 12)}')`);
  }
  if (s.length !== 34) {
    throw new ValidationError("accountSid", "wrong_length", `Account SID must be exactly 34 characters (got: ${s.length})`);
  }
  if (!/^[a-fA-F0-9]{32}$/.test(s.slice(2))) {
    throw new ValidationError("accountSid", "non_hex", "Account SID must contain only hex characters (a-f, 0-9)");
  }
  return s;
}

export function validateAuthToken(v: unknown): string {
  const s = trimOrEmpty(v);
  if (!s) throw new ValidationError("authToken", "required", "Auth Token is required");
  if (s.length !== 32) {
    throw new ValidationError("authToken", "wrong_length", `Auth Token must be exactly 32 characters (got: ${s.length})`);
  }
  if (!/^[a-fA-F0-9]{32}$/.test(s)) {
    throw new ValidationError("authToken", "non_hex", "Auth Token must contain only hex characters (a-f, 0-9)");
  }
  return s;
}

export function validateE164(v: unknown): string {
  const raw = typeof v === "string" ? v.trim() : "";
  if (!raw) throw new ValidationError("phoneNumber", "required", "Phone number is required");
  if (!raw.startsWith("+")) {
    throw new ValidationError("phoneNumber", "missing_plus", "Phone number must start with '+' (e.g. +14143386255)");
  }
  const digits = raw.slice(1);
  if (!/^\d+$/.test(digits)) {
    throw new ValidationError("phoneNumber", "non_digit", "Phone number must contain only digits after '+'");
  }
  if (digits.startsWith("0")) {
    throw new ValidationError("phoneNumber", "leading_zero", "Phone number country code cannot start with 0");
  }
  if (digits.length < 7) {
    throw new ValidationError("phoneNumber", "too_few_digits", `Phone number has too few digits: ${digits.length} (minimum 7)`);
  }
  if (digits.length > 15) {
    throw new ValidationError("phoneNumber", "too_many_digits", `Phone number has too many digits: ${digits.length} (maximum 15)`);
  }
  return raw;
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

// ponytail: fetch global; live-check uses Basic auth (username=SID, password=token).
// Twilio intentionally does not disclose which of the two is wrong on a 401, so the
// caller must surface a generic "SID or token is incorrect" message.
export async function liveCheckTwilioCreds(
  twilioApiBase: string,
  sid: string,
  token: string,
): Promise<void> {
  const url = `${twilioApiBase}/2010-04-01/Accounts/${sid}.json`;
  const auth = "Basic " + Buffer.from(`${sid}:${token}`).toString("base64");
  let res: Response;
  try {
    res = await fetch(url, { headers: { authorization: auth } });
  } catch (e) {
    throw new ValidationError("authToken", "twilio_unreachable", `Couldn't reach Twilio: ${(e as Error).message}`);
  }
  if (res.status === 200) return;
  if (res.status === 401) {
    throw new ValidationError("authToken", "invalid_credentials", "Your Account SID or Auth Token is incorrect");
  }
  if (res.status === 403) {
    throw new ValidationError("authToken", "account_suspended", "Twilio account is suspended — check your billing");
  }
  throw new ValidationError("authToken", "twilio_error", `Twilio returned status ${res.status}`);
}
