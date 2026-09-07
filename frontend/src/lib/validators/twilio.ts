// Mirror of backend/src/validators/twilio.ts — keep regexes byte-identical.
// Used for inline format validation and toast messages before submit.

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

const AC_SID = /^AC[a-fA-F0-9]{32}$/;
const AUTH_TOKEN = /^[a-fA-F0-9]{32}$/;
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

function trimOrEmpty(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

// Throws ValidationError on invalid input, returns the trimmed value on success.
// Same messages as the backend so the user sees identical copy.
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

// Server-side error -> user-friendly toast text. Keyed off the `code` the backend sends.
export function messageForBackendError(code: string | undefined, fallback: string): string {
  switch (code) {
    case "invalid_credentials": return "Your Account SID or Auth Token is incorrect";
    case "account_suspended": return "Twilio account is suspended — check your billing";
    case "twilio_unreachable": return "Couldn't reach Twilio. Try again in a moment.";
    case "twilio_error": return "Twilio returned an error. Try again.";
    case "invalid_e164": return "One or more phone numbers are not in valid E.164 format";
    case "wrong_prefix": return "Account SID must start with 'AC'";
    case "wrong_length": return "Account SID or Auth Token has the wrong length";
    case "non_hex": return "Account SID or Auth Token contains non-hex characters";
    case "required": return "Required field is missing";
    default: return fallback;
  }
}
