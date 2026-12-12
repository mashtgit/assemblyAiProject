import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { crmApi, industryLabel } from "../api";
import type { Business } from "../types";

export default function MyBusinesses() {
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    crmApi.listBusinesses()
      .then((r) => setBusinesses(r.businesses))
      .catch((e) => setErr(String((e as Error).message)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">My Businesses</h1>
        <Link
          to="/businesses/new"
          className="inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors px-3 py-1.5 text-sm bg-primary text-white hover:bg-primary-dark"
        >
          Create New CRM
        </Link>
      </div>
      {err && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>}

      <div className="grid gap-3">
        {loading && <p className="text-slate-400 text-sm">Loading...</p>}
        {!loading && businesses.length === 0 && (
          <p className="p-6 rounded-xl border border-slate-200 bg-white text-slate-400 text-sm text-center">
            No businesses yet — create your first
          </p>
        )}
        {businesses.map((business) => (
          <Link
            key={business.id}
            to={`/businesses/${business.id}/crm`}
            className="p-4 rounded-xl border border-slate-200 bg-white hover:border-primary transition-colors"
          >
            <p className="font-semibold">{business.name}</p>
            <p className="text-sm text-slate-500">{industryLabel(business.industry)}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
