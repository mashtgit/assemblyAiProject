import { useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../core/api";
import { readMakes } from "./config";
import type { WorkspacePageProps } from "../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";

export default function MakesTab({ business, onUpdated }: WorkspacePageProps) {
  const [makes, setMakes] = useState<string[]>(readMakes(business.config) ?? []);
  const [newMake, setNewMake] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  function add(e: FormEvent) {
    e.preventDefault();
    const value = newMake.trim();
    if (!value) return;
    if (makes.some((make) => make.toLowerCase() === value.toLowerCase())) {
      setError("Make already exists");
      return;
    }
    setMakes((current) => [...current, value]);
    setNewMake("");
    setError("");
    setSaved(false);
  }

  function remove(make: string) {
    setMakes((current) => current.filter((item) => item !== make));
    setSaved(false);
  }

  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const result = await crmApi.updateConfig(business.id, { ...business.config, makes });
      onUpdated(result.business);
      setSaved(true);
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="makes-title">
      <h2 id="makes-title" className="mb-1 font-semibold">Make</h2>
      <p className="mb-4 text-sm text-slate-500">Car makes this auto service can handle. New businesses start with all makes.</p>
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {saved && <div className="mb-3 rounded-lg bg-green-50 p-3 text-sm text-green-700">Saved</div>}
      {makes.length === 0 && <p className="mb-3 text-sm text-slate-400">No makes yet</p>}
      <ul className="mb-4 divide-y divide-slate-100 rounded-lg border border-slate-200">
        {makes.map((make) => (
          <li key={make} className="flex items-center gap-3 p-3 text-sm">
            <span className="flex-1 font-medium">{make}</span>
            <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${make}`} onClick={() => remove(make)}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="mb-4 flex gap-2">
        <input aria-label="New make" maxLength={100} value={newMake} onChange={(e) => setNewMake(e.target.value)} className={inputClass} placeholder="Add make" />
        <Button type="submit" size="sm" variant="secondary"><Plus className="h-4 w-4" aria-hidden="true" /> Add</Button>
      </form>
      <Button type="button" size="sm" loading={saving} onClick={() => void save()}>Save makes</Button>
    </section>
  );
}
