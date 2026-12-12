import { useEffect, useState } from "react";
import { crmApi } from "../../api";

type ModuleRow = { key: string; label: string; allowed: boolean; reason: string };

/**
 * Industry-compatible modules with the backend's allow/deny decision.
 * Incompatible modules (other industries' modules) are not listed at all:
 * they simply do not exist for this business.
 */
export default function ModulesPanel({ businessId }: { businessId: string }) {
  const [modules, setModules] = useState<ModuleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    crmApi.listModules(businessId)
      .then((result) => { if (active) setModules(result.modules.filter((m) => m.reason !== "incompatible")); })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [businessId]);

  if (loading) return <p className="text-sm text-slate-400">Loading modules...</p>;
  if (error) return <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>;

  return (
    <ul className="grid gap-3">
      {modules.map((m) => (
        <li
          key={m.key}
          data-module={m.key}
          className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4"
        >
          <div>
            <p className="font-semibold">{m.label}</p>
            <p className="text-xs text-slate-500">{m.key}</p>
          </div>
          {m.allowed ? (
            <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800">enabled</span>
          ) : (
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">{m.reason}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
