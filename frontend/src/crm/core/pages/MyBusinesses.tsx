import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { crmApi } from "../api";
import { industryLabel } from "../../templates";
import { Button } from "../../../theme";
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

  async function remove(business: Business) {
    if (!confirm(`Delete "${business.name}" and all its data? This cannot be undone.`)) return;
    setErr("");
    try {
      await crmApi.deleteBusiness(business.id);
      setBusinesses((current) => current.filter((b) => b.id !== business.id));
    } catch (e) {
      setErr(String((e as Error).message));
    }
  }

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
          <div
            key={business.id}
            className="flex items-center gap-3 p-4 rounded-xl border border-slate-200 bg-white hover:border-primary transition-colors"
          >
            <Link to={`/businesses/${business.id}/crm`} className="min-w-0 flex-1">
              <p className="font-semibold">{business.name}</p>
              <p className="text-sm text-slate-500">{industryLabel(business.industry)}</p>
            </Link>
            <Button
              size="sm"
              variant="ghost"
              className="text-red-600 hover:bg-red-50"
              aria-label={`Delete ${business.name}`}
              onClick={() => void remove(business)}
            >
              Delete
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
