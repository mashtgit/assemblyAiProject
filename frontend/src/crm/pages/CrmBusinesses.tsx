import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "../../theme";
import { crmApi, INDUSTRY_KEYS, industryLabel, isIndustryKey } from "../api";
import type { Business, IndustryKey } from "../types";

export default function CrmBusinesses() {
  const navigate = useNavigate();
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [name, setName] = useState("");
  const [industry, setIndustry] = useState<IndustryKey>("beauty_salon");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    crmApi.listBusinesses()
      .then((r) => setBusinesses(r.businesses))
      .catch((e) => setErr(String((e as Error).message)))
      .finally(() => setLoading(false));
  }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    setErr("");
    try {
      const { business } = await crmApi.createBusiness({ name: name.trim(), industry, timezone });
      navigate(`/dashboard/crm/${business.id}`);
    } catch (e) {
      setErr(String((e as Error).message));
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">CRM</h1>
      </div>
      {err && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>}

      <div className="grid gap-3 mb-6">
        {loading && <p className="text-slate-400 text-sm">Loading...</p>}
        {!loading && businesses.length === 0 && (
          <p className="p-6 rounded-xl border border-slate-200 bg-white text-slate-400 text-sm text-center">
            No businesses yet — create your first
          </p>
        )}
        {businesses.map((business) => (
          <Link
            key={business.id}
            to={`/dashboard/crm/${business.id}`}
            className="p-4 rounded-xl border border-slate-200 bg-white hover:border-primary transition-colors"
          >
            <p className="font-semibold">{business.name}</p>
            <p className="text-sm text-slate-500">{industryLabel(business.industry)}</p>
          </Link>
        ))}
      </div>

      <form onSubmit={create} className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="font-semibold mb-4">Create business</h2>
        <input type="hidden" name="timezone" value={timezone} readOnly />
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1" htmlFor="crm-business-name">Name</label>
            <input
              id="crm-business-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1" htmlFor="crm-business-industry">Industry</label>
            <select
              id="crm-business-industry"
              value={industry}
              onChange={(e) => { if (isIndustryKey(e.target.value)) setIndustry(e.target.value); }}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            >
              {INDUSTRY_KEYS.map((key) => (
                <option key={key} value={key}>{industryLabel(key)}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="mt-4">
          <Button size="sm" type="submit" disabled={!name.trim()}>Create business</Button>
        </div>
      </form>
    </div>
  );
}
