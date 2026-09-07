import { useEffect, useMemo, useState } from "react";
import { Button } from "../../theme";
import { api } from "../../lib/api";
import {
  ValidationError,
  isAccountSid,
  isAuthToken,
  validateAccountSid,
  validateAuthToken,
  validateE164,
  messageForBackendError,
} from "../../lib/validators";
import { useToast } from "../../components/ui";
import cn from "../../utils/classnames";

type PhoneRow = {
  id: string;
  phoneNumber: string;
  friendlyName: string | null;
  status: string;
  twilioSid: string | null;
  callerNameLookup: boolean;
};

type ResultItem = {
  phoneNumber: string;
  status: "ok" | "skipped_duplicate" | "not_in_account" | "foreign_webhook" | "twilio_error";
  pn?: string;
  currentVoiceUrl?: string;
  error?: string;
};

export default function Numbers() {
  const [account, setAccount] = useState<{ accountSid: string; last4: string | null } | null>(null);
  const [phones, setPhones] = useState<PhoneRow[]>([]);
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [bulk, setBulk] = useState("");
  const [callerNameLookupBulk, setCallerNameLookupBulk] = useState(false);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reconfiguringId, setReconfiguringId] = useState<string | null>(null);
  const [overridingId, setOverridingId] = useState<string | null>(null);
  const [confirmOverrideId, setConfirmOverrideId] = useState<string | null>(null);
  const [confirmOverrideUrl, setConfirmOverrideUrl] = useState<string | null>(null);
  const [togglingLookupId, setTogglingLookupId] = useState<string | null>(null);
  const [savingAccount, setSavingAccount] = useState(false);
  const [addingNumbers, setAddingNumbers] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkServerMessage, setBulkServerMessage] = useState<{ kind: "error" | "warn"; text: string } | null>(null);

  const toast = useToast();

  // ponytail: per-field inline error messages — derived from validators, no extra state.
  const sidError = useMemo(() => (sid.trim() && !isAccountSid(sid.trim()) ? sidInlineError(sid.trim()) : null), [sid]);
  const tokenError = useMemo(() => (token.trim() && !isAuthToken(token.trim()) ? tokenInlineError(token.trim()) : null), [token]);

  async function load() {
    const [a, p] = await Promise.allSettled([api.getTwilioAccount(), api.getPhoneNumbers()]);
    if (a.status === "fulfilled") {
      setAccount(a.value.account);
      const acc = a.value.account;
      if (acc) setSid((prev) => (prev === "" ? acc.accountSid : prev));
    } else {
      setErr(String((a.reason as Error)?.message ?? a.reason));
    }
    if (p.status === "fulfilled") {
      setPhones(p.value.phoneNumbers);
    } else {
      setErr(String((p.reason as Error)?.message ?? p.reason));
    }
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  async function saveAccount() {
    setAccountError(null);
    try {
      validateAccountSid(sid);
      validateAuthToken(token);
    } catch (e) {
      const v = e as ValidationError;
      setAccountError(v.message);
      return;
    }
    setSavingAccount(true);
    try {
      await api.saveTwilioAccount({ accountSid: sid.trim(), authToken: token.trim() });
      toast.success("Twilio account saved");
      setSid(""); setToken("");
      await load();
    } catch (e) {
      const v = e as Error & { code?: string };
      setAccountError(messageForBackendError(v.code, v.message));
    } finally { setSavingAccount(false); }
  }

  async function addNumbers() {
    setBulkError(null);
    setBulkServerMessage(null);
    const lines = bulk.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
    if (lines.length === 0) return;
    const bad: string[] = [];
    for (const line of lines) {
      try { validateE164(line); } catch { bad.push(line); }
    }
    if (bad.length) {
      setBulkError(`Invalid E.164 format: ${bad.join(", ")}`);
      return;
    }
    // ponytail: client-side duplicate check against already-loaded list (DB state) + within the input itself — no API call needed.
    const alreadyInList = new Set(phones.map((p) => p.phoneNumber));
    const seenInput = new Set<string>();
    const alreadyAdded: string[] = [];
    for (const line of lines) {
      if (alreadyInList.has(line) || seenInput.has(line)) {
        if (!alreadyAdded.includes(line)) alreadyAdded.push(line);
      }
      seenInput.add(line);
    }
    if (alreadyAdded.length) {
      setBulkError(duplicateMessage(alreadyAdded));
      return;
    }
    setAddingNumbers(true);
    try {
      const res = await api.addPhoneNumbers(bulk, callerNameLookupBulk);
      const results = res.results as ResultItem[];
      const duplicates = results.filter((r) => r.status === "skipped_duplicate");
      const foreignWebhooks: ResultItem[] = [];
      const notInAccount: ResultItem[] = [];
      const twilioErrors: ResultItem[] = [];
      for (const r of results) {
        if (r.status === "foreign_webhook") foreignWebhooks.push(r);
        else if (r.status === "not_in_account") notInAccount.push(r);
        else if (r.status === "twilio_error") twilioErrors.push(r);
      }
      // ponytail: race safety — number was added between page load and submit, server reports skipped_duplicate.
      // Shown in red like any other validation error: the number is NOT re-saved.
      if (duplicates.length) {
        const added = results.filter((r) => r.status === "ok").length;
        setBulkServerMessage({
          kind: "error",
          text: added > 0
            ? `Added ${added} number(s). ${duplicateMessage(duplicates.map((r) => r.phoneNumber))}`
            : duplicateMessage(duplicates.map((r) => r.phoneNumber)),
        });
      } else if (foreignWebhooks.length) {
        setBulkServerMessage({ kind: "warn", text: `${foreignWebhooks.length} number(s) have a foreign webhook. Check the list for details.` });
      } else if (notInAccount.length) {
        setBulkServerMessage({ kind: "error", text: `Not in your Twilio account: ${notInAccount.map((r) => r.phoneNumber).join(", ")}` });
      } else if (twilioErrors.length) {
        setBulkServerMessage({ kind: "error", text: `Twilio error on ${twilioErrors.length} number(s): ${twilioErrors[0].error ?? "unknown"}` });
      } else {
        toast.success(`Added ${results.filter((r) => r.status === "ok").length} number(s)`);
      }
      setBulk("");
      setCallerNameLookupBulk(false);
      await load();
    } catch (e) {
      const v = e as Error & { code?: string };
      setBulkError(messageForBackendError(v.code, v.message));
    } finally { setAddingNumbers(false); }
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
        <h2 className="font-semibold mb-3">Twilio Account {account ? <span className="text-xs font-normal text-emerald-600">• {account.accountSid.slice(0, 6)}... ****{account.last4}</span> : <span className="text-xs font-normal text-slate-400">• not connected</span>}</h2>
        <div className="grid sm:grid-cols-2 gap-4 mb-3">
          <div>
            <label className="block text-sm font-medium mb-1">TWILIO_ACCOUNT_SID</label>
            <input
              placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              value={sid}
              onChange={(e) => { setSid(e.target.value); setAccountError(null); }}
              className={cn(
                "w-full px-3 py-2 rounded-lg border bg-white text-sm",
                sidError || accountError ? "border-red-300 focus:border-red-500 focus:outline-red-200" : "border-slate-200",
              )}
            />
            {sidError && <p className="mt-1 text-xs text-red-600">{sidError}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">TWILIO_AUTH_TOKEN</label>
            <input type="password" placeholder="32 hex characters" value={token} onChange={(e) => { setToken(e.target.value); setAccountError(null); }} className={cn(
              "w-full px-3 py-2 rounded-lg border bg-white text-sm",
              tokenError || accountError ? "border-red-300 focus:border-red-500 focus:outline-red-200" : "border-slate-200",
            )} />
            {tokenError && <p className="mt-1 text-xs text-red-600">{tokenError}</p>}
          </div>
        </div>
        {accountError && <p className="mb-3 text-xs text-red-600">{accountError}</p>}
        <Button size="sm" onClick={saveAccount} disabled={!sid.trim() || !token.trim() || !!sidError || !!tokenError} loading={savingAccount}>
          Save SID / Token
        </Button>
        <p className="text-xs text-slate-400 mt-2">Token is encrypted with AES-GCM (SESSION_SECRET); GET returns only ****last4</p>
      </div>

      <div className="p-5 rounded-xl border border-slate-200 bg-white mb-6">
        <label className="block text-sm font-medium mb-1">Phone numbers (one per line, E.164)</label>
        <textarea
          placeholder={"+15551111111\n+15552222222"}
          rows={3}
          value={bulk}
          onChange={(e) => { setBulk(e.target.value); setBulkError(null); setBulkServerMessage(null); }}
          className={cn(
            "w-full px-3 py-2 rounded-lg border bg-white text-sm",
            bulkError ? "border-red-300 focus:border-red-500 focus:outline-red-200" : "border-slate-200",
          )}
        />
        {bulkError && <p className="mt-1 text-xs text-red-600">{bulkError}</p>}
        {bulkServerMessage && !bulkError && (
          <p className={cn(
            "mt-1 text-xs",
            bulkServerMessage.kind === "error" ? "text-red-600" : "text-amber-700",
          )}>{bulkServerMessage.text}</p>
        )}
        <label className="flex items-center gap-2 mt-3 text-sm">
          <input type="checkbox" checked={callerNameLookupBulk} onChange={(e) => setCallerNameLookupBulk(e.target.checked)} className="w-4 h-4" />
          <span>Caller Name Lookup (CNAM)</span>
        </label>
        <div className="flex gap-2 mt-3">
          <Button size="sm" onClick={addNumbers} disabled={!bulk.trim()} loading={addingNumbers}>
            Add numbers
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Number</th>
                <th className="text-left px-4 py-2 font-medium">Name</th>
                <th className="text-left px-4 py-2 font-medium">Caller Name Lookup</th>
                <th className="text-left px-4 py-2 font-medium">Webhook</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {phones.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                    No numbers yet. Add them above via textarea.
                  </td>
                </tr>
              ) : (
                phones.map((n) => (
                  <tr key={n.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 font-mono">{n.phoneNumber}</td>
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

// ponytail: produce the same message validateAccountSid throws, without try/catch in the render path.
function sidInlineError(s: string): string {
  if (!s.startsWith("AC")) return `Account SID must start with 'AC' (got: '${s.length > 12 ? s.slice(0, 12) + "…" : s}')`;
  if (s.length !== 34) return `Account SID must be exactly 34 characters (got: ${s.length})`;
  return "Account SID must contain only hex characters (a-f, 0-9)";
}

function tokenInlineError(s: string): string {
  if (s.length !== 32) return `Auth Token must be exactly 32 characters (got: ${s.length})`;
  return "Auth Token must contain only hex characters (a-f, 0-9)";
}

// ponytail: single place for the duplicate-number copy — singular/plural handled here.
function duplicateMessage(numbers: string[]): string {
  return numbers.length === 1
    ? `This number is already in your list — please enter a different one: ${numbers[0]}`
    : `These numbers are already in your list — please enter different ones: ${numbers.join(", ")}`;
}