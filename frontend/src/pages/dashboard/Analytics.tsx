import { useEffect, useState } from "react";
import { api, type CallRow, type TranscriptSegment } from "../../lib/api";

type Tab = "inbound" | "outbound";

function isSegments(v: unknown): v is TranscriptSegment[] {
  return Array.isArray(v) && v.every((s) =>
    typeof s === "object" && s !== null && typeof (s as { text?: unknown }).text === "string");
}

type Turn = { speaker: "agent" | "customer" | null; text: string; minConf: number | null; langs: string[] };

// ponytail: merge consecutive same-speaker segments into turns — a dialog of turns reads, a flat list doesn't.
function toTurns(segs: TranscriptSegment[]): Turn[] {
  const turns: Turn[] = [];
  for (const s of segs) {
    const last = turns[turns.length - 1];
    if (last && last.speaker === s.speaker) {
      last.text += " " + s.text;
      if (s.confidence !== null) last.minConf = last.minConf === null ? s.confidence : Math.min(last.minConf, s.confidence);
      if (s.language && !last.langs.includes(s.language)) last.langs.push(s.language);
    } else {
      turns.push({ speaker: s.speaker, text: s.text, minConf: s.confidence, langs: s.language ? [s.language] : [] });
    }
  }
  return turns;
}

function speakerLabel(speaker: Turn["speaker"]): string {
  return speaker === "agent" ? "Agent" : speaker === "customer" ? "Customer" : "—";
}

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
  const [viewText, setViewText] = useState<{ from: string; text: string; segments: TranscriptSegment[] | null } | null>(null);
  const [playId, setPlayId] = useState<string | null>(null);
  const [playErr, setPlayErr] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setSelected(new Set());
    setCalls(null);
    setErr("");
    api.getCalls(direction).then(
      (r) => setCalls(r.calls),
      (e) => setErr(String((e as Error)?.message ?? e)),
    );
  }, [direction]);

  async function onDeleteRecording(c: CallRow) {
    if (!confirm(`Delete recording for call from ${c.from}? Transcript stays.`)) return;
    try { await api.deleteRecording(c.id); setCalls((prev) => prev!.map((x) => x.id === c.id ? { ...x, twilioRecordingSid: null } : x)); }
    catch (e) { alert(String((e as Error).message)); }
  }

  async function onDeleteTranscript(c: CallRow) {
    if (!confirm(`Delete transcript for call from ${c.from}?`)) return;
    try { await api.deleteTranscript(c.id); setCalls((prev) => prev!.map((x) => x.id === c.id ? { ...x, transcriptText: null, timelineJson: null } : x)); }
    catch (e) { alert(String((e as Error).message)); }
  }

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
      {selected.size > 0 && (
        <div className="mb-3 flex items-center gap-3">
          <span className="text-sm text-slate-600">{selected.size} selected</span>
          <button
            className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-sm disabled:opacity-50"
            disabled={deleting}
            onClick={async () => {
              const n = selected.size;
              if (!confirm(`Delete ${n} call${n > 1 ? "s" : ""}? DB rows always removed; Twilio recordings removed where present.`)) return;
              setDeleting(true);
              try {
                const r = await api.bulkDeleteCalls([...selected]);
                setCalls((prev) => prev!.filter((x) => !r.ids.includes(x.id)));
                setSelected(new Set());
                if (r.warnings.length > 0) alert(`Deleted ${r.deleted}, Twilio warnings: ${r.warnings.length} (recordings kept remotely, rows removed).`);
              } catch (e) { alert(String((e as Error).message)); }
              finally { setDeleting(false); }
            }}
          >
            {deleting ? "Deleting…" : "Delete selected"}
          </button>
          <button className="text-sm underline text-slate-500" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2"><input type="checkbox" aria-label="Select all" checked={calls.length > 0 && selected.size === calls.length} onChange={(e) => setSelected(e.target.checked ? new Set(calls.map((c) => c.id)) : new Set())} /></th>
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
                  <td className="px-4 py-2"><input type="checkbox" aria-label={`Select call ${c.id}`} checked={selected.has(c.id)} onChange={() => setSelected((prev) => { const n = new Set(prev); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })} /></td>
                  <td className="px-4 py-2 whitespace-nowrap">{new Date(c.createdAt).toLocaleString()}</td>
                  <td className="px-4 py-2 font-mono">{c.from}</td>
                  <td className="px-4 py-2">{c.fromCountry ?? "—"}</td>
                  <td className="px-4 py-2">{c.callerName ?? "—"}</td>
                  <td className="px-4 py-2 font-mono">{c.to}</td>
                  <td className="px-4 py-2">{formatDuration(c.durationSeconds)}</td>
                  <td className="px-4 py-2">{formatCost(c.cost, c.costUnit)}</td>
                  <td className="px-4 py-2">{c.status}</td>
                  <td className="px-4 py-2">
                    {c.transcriptText
                      ? <span className="space-x-2"><button className="underline" onClick={() => setViewText({ from: c.from, text: c.transcriptText!, segments: isSegments(c.timelineJson) ? c.timelineJson : null })}>View</button><button className="text-red-600 underline" onClick={() => onDeleteTranscript(c)}>Delete</button></span>
                      : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="px-4 py-2">
                    {c.twilioRecordingSid
                      ? <span className="space-x-2"><button className="underline" onClick={() => { setPlayErr(""); setPlayId(c.id); }}>Play</button><button className="text-red-600 underline" onClick={() => onDeleteRecording(c)}>Delete</button></span>
                      : <span className="text-slate-400">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {viewText && (
        <div className="fixed inset-0 bg-black/40 grid place-items-center p-4 z-50" onClick={() => setViewText(null)}>
          <div className="bg-white rounded-xl max-w-lg w-full p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-semibold mb-2">Transcript — {viewText.from}</h3>
            {viewText.segments && viewText.segments.length > 0 ? (
              <div className="space-y-3 max-h-[50vh] overflow-auto">
                {toTurns(viewText.segments).map((t, i) => (
                  <div key={i} className={t.minConf !== null && t.minConf < 0.6 ? "opacity-70 italic" : ""}
                    title={t.minConf !== null && t.minConf < 0.6 ? `Low recognition confidence (${Math.round(t.minConf * 100)}%)` : undefined}>
                    <p className="text-xs font-semibold text-slate-500">
                      {speakerLabel(t.speaker)}
                      {t.langs.length > 0 && <span className="ml-1 font-normal">[{t.langs.join(", ")}]</span>}
                    </p>
                    <p className="text-sm whitespace-pre-wrap">{t.text}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm whitespace-pre-wrap max-h-[50vh] overflow-auto">{viewText.text}</p>
            )}
            <div className="flex justify-end gap-2 mt-4"><button className="px-3 py-1.5 rounded-lg border text-sm" onClick={() => { const copy = viewText.segments && viewText.segments.length > 0 ? toTurns(viewText.segments).map((t) => `${speakerLabel(t.speaker)}: ${t.text}`).join("\n") : viewText.text; navigator.clipboard?.writeText(copy).catch(() => {}); }}>Copy</button><button className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-sm" onClick={() => setViewText(null)}>Close</button></div>
          </div>
        </div>
      )}
      {playId && (
        <div className="fixed inset-0 bg-black/40 grid place-items-center p-4 z-50" onClick={() => setPlayId(null)}>
          <div className="bg-white rounded-xl max-w-md w-full p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-semibold mb-3">Recording</h3>
            {playErr && <p className="mb-2 text-sm text-red-700">{playErr}</p>}
            <audio controls autoPlay preload="none" className="w-full" src={api.getRecordingUrl(playId)}
              onError={() => setPlayErr("Recording unavailable in Twilio (deleted, still processing, or stored in external S3).")} />
            <div className="flex justify-end mt-4"><button className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-sm" onClick={() => setPlayId(null)}>Close</button></div>
          </div>
        </div>
      )}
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
