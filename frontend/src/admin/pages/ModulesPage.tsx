import { useEffect, useState } from "react";
import { adminApi } from "../api";

export default function ModulesPage() {
  const [modules, setModules] = useState<{ key: string; label: string; sortOrder: number }[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    adminApi.listModules()
      .then((r) => setModules(r.modules))
      .catch((e) => setError(String((e as Error).message)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Modules</h1>
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loading && <p className="text-sm text-slate-400">Loading...</p>}
      <ul className="grid gap-3">
        {modules.map((m) => (
          <li key={m.key} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4">
            <span className="font-semibold">{m.label}</span>
            <span className="text-sm text-slate-500">{m.key} · #{m.sortOrder}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
