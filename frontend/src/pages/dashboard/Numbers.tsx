import { useEffect, useState } from "react";
import { Button } from "../../theme";
import { api } from "../../lib/api";
import { normalizePhoneRow, formatAccount, type PhoneRow } from "../../components/NumberConnect";
import { useToast } from "../../components/ui";

export default function Numbers() {
  const [phones, setPhones] = useState<PhoneRow[]>([]);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reconfiguringId, setReconfiguringId] = useState<string | null>(null);
  const [overridingId, setOverridingId] = useState<string | null>(null);
  const [confirmOverrideId, setConfirmOverrideId] = useState<string | null>(null);
  const [confirmOverrideUrl, setConfirmOverrideUrl] = useState<string | null>(null);
  const [togglingLookupId, setTogglingLookupId] = useState<string | null>(null);

  const toast = useToast();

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

  async function del(id: string) {
    setErr("");
    setDeletingId(id);
    try {
      await api.deletePhoneNumber(id);
      // Stage B: deleting a callmax row returns the pool number to the pool.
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

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Number</th>
                <th className="text-left px-4 py-2 font-medium">Account</th>
                <th className="text-left px-4 py-2 font-medium">Source</th>
                <th className="text-left px-4 py-2 font-medium">Name</th>
                <th className="text-left px-4 py-2 font-medium">Caller Name Lookup</th>
                <th className="text-left px-4 py-2 font-medium">Webhook</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {phones.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                    No numbers yet. Add one in the Agents constructor.
                  </td>
                </tr>
              ) : (
                phones.map((n) => (
                  <tr key={n.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 font-mono">{n.phoneNumber}</td>
                    <td className="px-4 py-2 font-mono text-xs text-slate-500">{formatAccount(n.account)}</td>
                    <td className="px-4 py-2">
                      {n.source === "callmax" ? (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-xs">Callmax pool</span>
                      ) : n.source === "ClientRealNumber" ? (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-xs">Client real number</span>
                      ) : (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-xs">Your Twilio</span>
                      )}
                    </td>
                    <td className="px-4 py-2">{n.friendlyName ?? "—"}</td>
                    <td className="px-4 py-2">
                      {n.source === "ClientRealNumber" ? (
                        <span className="text-xs text-slate-400">—</span>
                      ) : (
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
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {n.source === "ClientRealNumber" ? (
                        <span className="text-xs text-slate-400">—</span>
                      ) : n.source === "ClientTwilioNumber" && !n.twilioSid ? (
                        <span className="text-xs text-slate-500">Not connected — open the agent to add SID/token</span>
                      ) : n.twilioSid ? (
                        <>
                          <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs mr-2">Configured</span>
                          {n.source === "ClientTwilioNumber" && (
                            <Button size="sm" variant="ghost" onClick={() => reconfigure(n.id)} loading={reconfiguringId === n.id} disabled={reconfiguringId === n.id}>
                              Check webhook
                            </Button>
                          )}
                        </>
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
