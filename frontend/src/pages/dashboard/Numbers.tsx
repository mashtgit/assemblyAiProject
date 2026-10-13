import { useEffect, useMemo, useState } from "react";
import { Button } from "../../theme";
import { api } from "../../lib/api";
import {
  isAccountSid,
  isAuthToken,
  isE164,
  validateAccountSid,
  validateAuthToken,
  validateE164,
  messageForBackendError,
} from "../../lib/validators";
import { useToast } from "../../components/ui";
import cn from "../../utils/classnames";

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

export default function Numbers() {
  const [phones, setPhones] = useState<PhoneRow[]>([]);
  const [phone, setPhone] = useState("");
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [callerNameLookup, setCallerNameLookup] = useState(false);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reconfiguringId, setReconfiguringId] = useState<string | null>(null);
  const [overridingId, setOverridingId] = useState<string | null>(null);
  const [confirmOverrideId, setConfirmOverrideId] = useState<string | null>(null);
  const [confirmOverrideUrl, setConfirmOverrideUrl] = useState<string | null>(null);
  const [togglingLookupId, setTogglingLookupId] = useState<string | null>(null);
  const [addingNumber, setAddingNumber] = useState(false);
  const [formError, setFormError] = useState<FormError>(null);

  const toast = useToast();

  // ponytail: per-field inline error messages — same copy as validate* throws, derived without extra state.
  const phoneError = useMemo(() => inlineError(() => validateE164(phone)), [phone]);
  const sidError = useMemo(() => inlineError(() => validateAccountSid(sid)), [sid]);
  const tokenError = useMemo(() => inlineError(() => validateAuthToken(token)), [token]);

  async function load() {
    try {
      const p = await api.getPhoneNumbers();
      setPhones(p.phoneNumbers.map(normalizePhoneRow));
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
    }
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function addNumber() {
    setFormError(null);
    try {
      const e164 = validateE164(phone);
      const accountSid = validateAccountSid(sid);
      const authToken = validateAuthToken(token);
      setAddingNumber(true);
      try {
        const res = await api.addPhoneNumbers({ phoneNumber: e164, accountSid, authToken, callerNameLookup });
        // ponytail: reverse-skew (new FE → old BE returns {results}, no result) — toast ok, backend must deploy first.
        const t = toastForAddResult(res.result?.status, e164);
        toast[t.kind](t.message);
        setPhone("");
        await load();
      } catch (e) {
        const v = e as Error & { code?: string; field?: string };
        setFormError({ message: messageForBackendError(v.code, v.message), field: fieldForBackendField(v.field, v.code) });
      } finally { setAddingNumber(false); }
    } catch (e) {
      const v = e as Error & { field?: string };
      setFormError({ message: v.message, field: fieldForBackendField(v.field) });
    }
  }

  async function del(id: string) {
    setErr("");
    setDeletingId(id);
    try {
      await api.deletePhoneNumber(id);
      await load();
    } catch (e) { toast.error((e as Error).message); }
    finally { setDeletingId(null); }
  }

  async function reconfigure(id: string) {
    setErr(""); setReconfiguringId(id);
    try {
      await api.reconfigurePhoneNumber(id);
      toast.success("Number reconfigured");
      await load();
    } catch (e) {
      const err = e as Error;
      if (err.message.includes("409")) {
        // foreign webhook - show confirm override (banner with action)
        const match = err.message.match(/currentVoiceUrl":\s*"([^"]+)"/);
        if (match) {
          setConfirmOverrideId(id);
          setConfirmOverrideUrl(match[1]);
        } else {
          setErr("This number has a foreign webhook. Click Override to take control.");
        }
      } else {
        toast.error(err.message);
      }
    } finally { setReconfiguringId(null); }
  }

  async function override(id: string) {
    setErr(""); setOverridingId(id); setConfirmOverrideId(null); setConfirmOverrideUrl(null);
    try {
      await api.overridePhoneNumber(id);
      toast.success("Webhook overridden");
      await load();
    } catch (e) { toast.error((e as Error).message); }
    finally { setOverridingId(null); }
  }

  async function toggleLookup(id: string, current: boolean) {
    setErr(""); setTogglingLookupId(id);
    try {
      await api.updatePhoneNumber(id, { callerNameLookup: !current });
      setPhones(phones.map((p) => p.id === id ? { ...p, callerNameLookup: !current } : p));
    } catch (e) { toast.error((e as Error).message); }
    finally { setTogglingLookupId(null); }
  }

  if (loading) return <div className="p-6 text-slate-400">Loading...</div>;

  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Numbers</h1>
      {err && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>}
      {confirmOverrideId && (
        <div className="mb-4 p-3 rounded-lg bg-amber-50 text-amber-800 text-sm flex gap-2 items-center">
          <span>Number is controlled by <code>{confirmOverrideUrl}</code>. Override?</span>
          <Button size="sm" onClick={() => override(confirmOverrideId)} loading={overridingId === confirmOverrideId}>Override</Button>
          <Button size="sm" variant="ghost" onClick={() => { setConfirmOverrideId(null); setConfirmOverrideUrl(null); }}>Cancel</Button>
        </div>
      )}

      <div className="p-5 rounded-xl border border-slate-200 bg-white mb-6">
        <div className="grid sm:grid-cols-3 gap-4 mb-3">
          <div>
            <label className="block text-sm font-medium mb-1">Phone (E.164)</label>
            <input
              placeholder="+15551111111"
              value={phone}
              onChange={(e) => { setPhone(e.target.value); setFormError(null); }}
              className={cn(
                "w-full px-3 py-2 rounded-lg border bg-white text-sm font-mono",
                phoneError || formError?.field === "phone" ? "border-red-300 focus:border-red-500 focus:outline-red-200" : "border-slate-200",
              )}
            />
            {phoneError && <p className="mt-1 text-xs text-red-600">{phoneError}</p>}
          </div>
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
          <Button size="sm" onClick={addNumber} disabled={!canAddNumber(phone, sid, token)} loading={addingNumber}>
            Add number
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Number</th>
                <th className="text-left px-4 py-2 font-medium">Account</th>
                <th className="text-left px-4 py-2 font-medium">Name</th>
                <th className="text-left px-4 py-2 font-medium">Caller Name Lookup</th>
                <th className="text-left px-4 py-2 font-medium">Webhook</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {phones.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                    No numbers yet. Add one above.
                  </td>
                </tr>
              ) : (
                phones.map((n) => (
                  <tr key={n.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 font-mono">{n.phoneNumber}</td>
                    <td className="px-4 py-2 font-mono text-xs text-slate-500">{formatAccount(n.account)}</td>
                    <td className="px-4 py-2">{n.friendlyName ?? "—"}</td>
                    <td className="px-4 py-2">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={n.callerNameLookup}
                          onChange={() => toggleLookup(n.id, n.callerNameLookup)}
                          disabled={togglingLookupId === n.id}
                          className="w-4 h-4"
                        />
                        <span className="text-xs text-slate-500">Enabled</span>
                      </label>
                    </td>
                    <td className="px-4 py-2">
                      {n.twilioSid ? (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs">Configured</span>
                      ) : (
                        <>
                          <span className="inline-flex px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-xs mr-2">Not configured</span>
                          <Button size="sm" variant="ghost" onClick={() => reconfigure(n.id)} loading={reconfiguringId === n.id} disabled={reconfiguringId === n.id}>
                            Configure now
                          </Button>
                        </>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Button size="sm" variant="ghost" onClick={() => del(n.id)} loading={deletingId === n.id} disabled={deletingId === n.id}>
                        Delete
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ponytail: run a throwing validator, return null on blank input (no error before typing) or its message on invalid.
function inlineError(validate: () => string): string | null {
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
