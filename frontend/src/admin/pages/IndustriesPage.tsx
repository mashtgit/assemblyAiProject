import { useEffect, useState } from "react";
import { adminApi } from "../api";

export default function IndustriesPage() {
  const [industries, setIndustries] = useState<{ key: string; name: string }[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    adminApi.listIndustries()
      .then((r) => setIndustries(r.industries))
      .catch((e) => setError(String((e as Error).message)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Industries</h1>
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loading && <p className="text-sm text-slate-400">Loading...</p>}
      <ul className="grid gap-3">
        {industries.map((industry) => (
          <li key={industry.key} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4">
            <span className="font-semibold">{industry.name}</span>
            <span className="text-sm text-slate-500">{industry.key}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
