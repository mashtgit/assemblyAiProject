import { useEffect, useState } from "react";
import { Button } from "../../theme";
import { api } from "../../lib/api";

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
    setErr("");
    try {
      await api.saveTwilioAccount({ accountSid: sid.trim(), authToken: token.trim() });
      setSid(""); setToken("");
      await load();
    } catch (e) { setErr(String((e as Error).message)); }
  }

  async function addNumbers() {
    setErr("");
    try {
      const res = await api.addPhoneNumbers(bulk, callerNameLookupBulk);
      // check for foreign_webhook or errors in results
      const results = res.results as ResultItem[];
      for (const r of results) {
        if (r.status === "foreign_webhook") {
          setErr(`Number ${r.phoneNumber} is controlled by ${r.currentVoiceUrl}. Use "Override" in the list to take control.`);
        } else if (r.status === "not_in_account") {
          setErr(`Number ${r.phoneNumber} not found in your Twilio account.`);
        } else if (r.status === "twilio_error") {
          setErr(`Twilio error for ${r.phoneNumber}: ${r.error}`);
        }
      }
      setBulk("");
      setCallerNameLookupBulk(false);
      await load();
    } catch (e) { setErr(String((e as Error).message)); }
  }

  async function del(id: string) {
    setErr("");
    setDeletingId(id);
    try {
      await api.deletePhoneNumber(id);
      await load();
    } catch (e) { setErr(String((e as Error).message)); }
    finally { setDeletingId(null); }
  }

  async function reconfigure(id: string) {
    setErr(""); setReconfiguringId(id);
    try {
      await api.reconfigurePhoneNumber(id);
      await load();
    } catch (e) {
      const err = e as Error;
      if (err.message.includes("409")) {
        // foreign webhook - show confirm override
        const match = err.message.match(/currentVoiceUrl":\s*"([^"]+)"/);
        if (match) {
          setConfirmOverrideId(id);
          setConfirmOverrideUrl(match[1]);
        } else {
          setErr("This number has a foreign webhook. Click Override to take control.");
        }
      } else {
        setErr(err.message);
      }
    } finally { setReconfiguringId(null); }
  }

  async function override(id: string) {
    setErr(""); setOverridingId(id); setConfirmOverrideId(null); setConfirmOverrideUrl(null);
    try {
      await api.overridePhoneNumber(id);
      await load();
    } catch (e) { setErr(String((e as Error).message)); }
    finally { setOverridingId(null); }
  }

  async function toggleLookup(id: string, current: boolean) {
    setErr(""); setTogglingLookupId(id);
    try {
      await api.updatePhoneNumber(id, { callerNameLookup: !current });
      setPhones(phones.map((p) => p.id === id ? { ...p, callerNameLookup: !current } : p));
    } catch (e) { setErr(String((e as Error).message)); }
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
              onChange={(e) => setSid(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">TWILIO_AUTH_TOKEN</label>
            <input type="password" placeholder="****abcd" value={token} onChange={(e) => setToken(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
          </div>
        </div>
        <Button size="sm" onClick={saveAccount} disabled={!sid.trim() || !token.trim()}>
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
          onChange={(e) => setBulk(e.target.value)}
          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
        />
        <label className="flex items-center gap-2 mt-3 text-sm">
          <input type="checkbox" checked={callerNameLookupBulk} onChange={(e) => setCallerNameLookupBulk(e.target.checked)} className="w-4 h-4" />
          <span>Caller Name Lookup (CNAM)</span>
        </label>
        <div className="flex gap-2 mt-3">
          <Button size="sm" onClick={addNumbers} disabled={!bulk.trim()}>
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