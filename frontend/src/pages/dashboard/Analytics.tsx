import { useEffect, useState } from "react";
import { api, type CallRow } from "../../lib/api";

type Tab = "inbound" | "outbound";

function formatCost(cost: string | null, unit: string | null): string {
  if (!cost) return "—";
  const n = Math.abs(parseFloat(cost));
  if (Number.isNaN(n)) return "—";
  return unit ? `${n} ${unit}` : String(n);
}

function formatDuration(sec: number | null): string {
  if (sec === null || sec === undefined) return "—";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function Totals({ calls }: { calls: CallRow[] }) {
  const minutes = calls.reduce((a, c) => a + (c.durationSeconds ?? 0), 0) / 60;
  const byUnit = new Map<string, number>();
  for (const c of calls) {
    if (!c.cost) continue;
    const n = Math.abs(parseFloat(c.cost));
    if (Number.isNaN(n)) continue;
    byUnit.set(c.costUnit ?? "?", (byUnit.get(c.costUnit ?? "?") ?? 0) + n);
  }
  const costStr = byUnit.size === 0
    ? "—"
    : [...byUnit.entries()].map(([u, v]) => `${Math.round(v * 100000) / 100000} ${u}`).join(" + ");
  return (
    <div className="grid sm:grid-cols-3 gap-4 mb-6">
      <div className="p-4 rounded-xl border border-slate-200 bg-white">
        <p className="text-2xl font-bold">{calls.length}</p>
        <p className="text-sm text-slate-500">Total calls</p>
      </div>
      <div className="p-4 rounded-xl border border-slate-200 bg-white">
        <p className="text-2xl font-bold">{Math.round(minutes * 10) / 10}</p>
        <p className="text-sm text-slate-500">Minutes</p>
      </div>
      <div className="p-4 rounded-xl border border-slate-200 bg-white">
        <p className="text-2xl font-bold">{costStr}</p>
        <p className="text-sm text-slate-500">Total cost</p>
      </div>
    </div>
  );
}

function CallsTable({ direction }: { direction: Tab }) {
  const [calls, setCalls] = useState<CallRow[] | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    setCalls(null);
    setErr("");
    api.getCalls(direction).then(
      (r) => setCalls(r.calls),
      (e) => setErr(String((e as Error)?.message ?? e)),
    );
  }, [direction]);

  if (err) return <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>;
  if (calls === null) return <div className="p-6 text-slate-400">Loading...</div>;
  if (calls.length === 0) {
    return (
      <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center text-slate-400">
        {direction === "outbound"
          ? "No outbound calls yet. Outbound calling is coming in stage 2."
          : "No inbound calls yet. They will appear here after the first call."}
      </div>
    );
  }

  return (
    <div>
      <Totals calls={calls} />
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Date/Time</th>
                <th className="text-left px-4 py-2 font-medium">From</th>
                <th className="text-left px-4 py-2 font-medium">From Country</th>
                <th className="text-left px-4 py-2 font-medium">Caller Name</th>
                <th className="text-left px-4 py-2 font-medium">To</th>
                <th className="text-left px-4 py-2 font-medium">Duration</th>
                <th className="text-left px-4 py-2 font-medium">Cost</th>
                <th className="text-left px-4 py-2 font-medium">Status</th>
                <th className="text-left px-4 py-2 font-medium">Transcript</th>
                <th className="text-left px-4 py-2 font-medium">Recording</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((c) => (
                <tr key={c.id} className="border-t border-slate-100">
                  <td className="px-4 py-2 whitespace-nowrap">{new Date(c.createdAt).toLocaleString()}</td>
                  <td className="px-4 py-2 font-mono">{c.from}</td>
                  <td className="px-4 py-2">{c.fromCountry ?? "—"}</td>
                  <td className="px-4 py-2">{c.callerName ?? "—"}</td>
                  <td className="px-4 py-2 font-mono">{c.to}</td>
                  <td className="px-4 py-2">{formatDuration(c.durationSeconds)}</td>
                  <td className="px-4 py-2">{formatCost(c.cost, c.costUnit)}</td>
                  <td className="px-4 py-2">{c.status}</td>
                  <td className="px-4 py-2 text-slate-400" title="Transcript fetching ships in a follow-up task">— soon</td>
                  <td className="px-4 py-2 text-slate-400" title="Recording download ships in a follow-up task">— soon</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default function Analytics() {
  const [tab, setTab] = useState<Tab>("inbound");
  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Analytics</h1>
      <div className="flex gap-2 mb-6">
        {(["inbound", "outbound"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-lg text-sm font-medium capitalize ${
              tab === t ? "bg-slate-900 text-white" : "bg-white border border-slate-200 text-slate-600"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      <CallsTable key={tab} direction={tab} />
    </div>
  );
}
