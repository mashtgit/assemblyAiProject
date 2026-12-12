import { useEffect, useState } from "react";
import { adminApi } from "../api";

type Plan = { key: string; name: string; modules: { moduleKey: string }[] };

export default function PlansPage() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    adminApi.listPlans()
      .then((r) => setPlans(r.plans))
      .catch((e) => setError(String((e as Error).message)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Plans</h1>
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loading && <p className="text-sm text-slate-400">Loading...</p>}
      <ul className="grid gap-3">
        {plans.map((plan) => (
          <li key={plan.key} className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="font-semibold">{plan.name} <span className="text-sm font-normal text-slate-500">({plan.key})</span></p>
            <p className="mt-1 text-sm text-slate-500">Modules: {plan.modules.map((m) => m.moduleKey).join(", ") || "—"}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
