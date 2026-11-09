import { useMemo, useState } from "react";
import { Button } from "../theme";
import { api } from "../lib/api";
import {
  isAccountSid,
  isAuthToken,
  isE164,
  validateAccountSid,
  validateAuthToken,
  validateE164,
  messageForBackendError,
} from "../lib/validators";
import { useToast } from "./ui";
import cn from "../utils/classnames";

// Number connection card — shared by Agents constructor ("Your Twilio" scenario)
// and reusable anywhere a Twilio number is added. Helpers are exported for tests.

export type RowAccount = {
  accountSidMasked: string;
  last4: string | null;
  label: string | null;
} | null;

export type PhoneRow = {
  id: string;
  phoneNumber: string;
  friendlyName: string | null;
  status: string;
  twilioSid: string | null;
  callerNameLookup: boolean;
  source?: string;
  saasNumberId?: string | null;
  account: RowAccount;
};

type RawRow = Omit<PhoneRow, "account"> & {
  account?: { accountSidMasked: string; last4: string | null; label: string | null } | null;
};

// ponytail: legacy GET rows may carry no account field — normalize to null so the table never crashes.
export function normalizePhoneRow(raw: RawRow): PhoneRow {
  return { ...raw, account: raw.account ?? null };
}

export function formatAccount(account: RowAccount | undefined): string {
  if (!account) return "—";
  return account.last4 ? `${account.accountSidMasked} ····${account.last4}` : account.accountSidMasked;
}

export function canAddNumber(phone: string, sid: string, token: string): boolean {
  return isE164(phone.trim()) && isAccountSid(sid.trim()) && isAuthToken(token.trim());
}

export type ExistingNumber = { id: string; phoneNumber: string; twilioSid: string | null };

// ponytail: only a connected row can be reused without credentials; a draft row
// (twilioSid null) still goes through the API so it gets linked.
export function findConnectedNumber(rows: ExistingNumber[], e164: string): ExistingNumber | undefined {
  return rows.find((r) => r.phoneNumber === e164 && !!r.twilioSid);
}

export type FormField = "phone" | "sid" | "token";
export type FormError = { message: string; field?: FormField } | null;

// ponytail: backend sends ValidationError field names — map to form inputs; unknown/absent → message only.
// Credential failures (invalid_credentials/account_suspended/twilio_unreachable) are deliberately
// field:"authToken" (hides which half is wrong) — show message-only, never paint one box red.
export function fieldForBackendField(field: string | undefined, code?: string): FormField | undefined {
  if (code === "invalid_credentials" || code === "account_suspended" || code === "twilio_unreachable" || code === "twilio_error") {
    return undefined;
  }
  if (field === "phoneNumber") return "phone";
  if (field === "accountSid") return "sid";
  if (field === "authToken") return "token";
  return undefined;
}

// ponytail: foreign_webhook is a warning, not success — Twilio still points at the foreign webhook.
// status is optional: old backend answers {results} with no result (reverse-skew) — default to success, never crash.
export function toastForAddResult(status: "ok" | "foreign_webhook" | undefined, e164: string): {
  kind: "success" | "warn";
  message: string;
} {
  if (status === "foreign_webhook") {
    return {
      kind: "warn",
      message: `Added ${e164} — a foreign webhook is still active; this number is not routed to you yet.`,
    };
  }
  return { kind: "success", message: `Added ${e164}` };
}

type NumberConnectProps = {
  onAdded?: (id: string) => void;
  phone?: string;
  onPhoneChange?: (v: string) => void;
  showPhone?: boolean;
  existingNumbers?: ExistingNumber[];
};

export default function NumberConnect({
  onAdded,
  phone,
  onPhoneChange,
  showPhone = true,
  existingNumbers,
}: NumberConnectProps) {
  const [internalPhone, setInternalPhone] = useState("");
  const value = phone ?? internalPhone;
  const setValue = onPhoneChange ?? setInternalPhone;
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [callerNameLookup, setCallerNameLookup] = useState(false);
  const [addingNumber, setAddingNumber] = useState(false);
  const [formError, setFormError] = useState<FormError>(null);

  const toast = useToast();

  // ponytail: per-field inline error messages — same copy as validate* throws, derived without extra state.
  const phoneError = useMemo(() => inlineError(() => validateE164(value)), [value]);
  const sidError = useMemo(() => inlineError(() => validateAccountSid(sid)), [sid]);
  const tokenError = useMemo(() => inlineError(() => validateAuthToken(token)), [token]);

  async function addNumber() {
    setFormError(null);
    try {
      const e164 = validateE164(value);
      const accountSid = validateAccountSid(sid);
      const authToken = validateAuthToken(token);
      const existing = findConnectedNumber(existingNumbers ?? [], e164);
      if (existing) {
        toast.success(`Using existing number ${e164}`);
        onAdded?.(existing.id);
        if (!onPhoneChange) setInternalPhone("");
        return;
      }
      setAddingNumber(true);
      try {
        const res = await api.addPhoneNumbers({ phoneNumber: e164, accountSid, authToken, callerNameLookup });
        // ponytail: reverse-skew (new FE → old BE returns {results}, no result) — toast ok, backend must deploy first.
        const t = toastForAddResult(res.result?.status, e164);
        toast[t.kind](t.message);
        if (!onPhoneChange) setInternalPhone("");
        onAdded?.(res.result.id);
      } catch (e) {
        const v = e as Error & { code?: string; field?: string };
        setFormError({ message: messageForBackendError(v.code, v.message), field: fieldForBackendField(v.field, v.code) });
      } finally { setAddingNumber(false); }
    } catch (e) {
      const v = e as Error & { field?: string };
      setFormError({ message: v.message, field: fieldForBackendField(v.field) });
    }
  }

  return (
    <div className="w-full">
      <div className={cn("grid gap-4 mb-3", showPhone ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        {showPhone && (
          <div>
            <label className="block text-sm font-medium mb-1">Phone (E.164)</label>
            <input
              placeholder="+15551111111"
              value={value}
              onChange={(e) => { setValue(e.target.value); setFormError(null); }}
              className={cn(
                "w-full px-3 py-2 rounded-lg border bg-white text-sm font-mono",
                phoneError || formError?.field === "phone" ? "border-red-300 focus:border-red-500 focus:outline-red-200" : "border-slate-200",
              )}
            />
            {phoneError && <p className="mt-1 text-xs text-red-600">{phoneError}</p>}
          </div>
        )}
        <div>
          <label className="block text-sm font-medium mb-1">Account SID</label>
          <input
            placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
            value={sid}
            onChange={(e) => { setSid(e.target.value); setFormError(null); }}
            className={cn(
              "w-full px-3 py-2 rounded-lg border bg-white text-sm font-mono",
              sidError || formError?.field === "sid" ? "border-red-300 focus:border-red-500 focus:outline-red-200" : "border-slate-200",
            )}
          />
          {sidError && <p className="mt-1 text-xs text-red-600">{sidError}</p>}
        </div>
        <div>
          <label className="block text-sm font-medium mb-1">Auth Token</label>
          <input
            type="password"
            placeholder="32 hex characters"
            value={token}
            onChange={(e) => { setToken(e.target.value); setFormError(null); }}
            className={cn(
              "w-full px-3 py-2 rounded-lg border bg-white text-sm font-mono",
              tokenError || formError?.field === "token" ? "border-red-300 focus:border-red-500 focus:outline-red-200" : "border-slate-200",
            )}
          />
          {tokenError && <p className="mt-1 text-xs text-red-600">{tokenError}</p>}
        </div>
      </div>
      {formError && <p className="mb-3 text-xs text-red-600">{formError.message}</p>}
      <div className="flex items-center gap-4">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={callerNameLookup} onChange={(e) => setCallerNameLookup(e.target.checked)} className="w-4 h-4" />
          <span>Caller Name Lookup (CNAM)</span>
        </label>
        <Button size="sm" onClick={addNumber} disabled={!canAddNumber(value, sid, token)} loading={addingNumber}>
          Add number
        </Button>
      </div>
    </div>
  );
}

// ponytail: run a throwing validator, return null on blank input (no error before typing) or its message on invalid.
export function inlineError(validate: () => string): string | null {
  try {
    validate();
    return null;
  } catch (e) {
    const v = e as { field?: string; message?: string };
    // required (blank) is not an inline error — the Add button stays disabled instead.
    if (v.field && (e as { code?: string }).code === "required") return null;
    return v.message ?? "Invalid value";
  }
}
