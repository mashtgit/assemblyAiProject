import { useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../core/api";
import { readFuelTypes } from "./config";
import type { WorkspacePageProps } from "../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";

export default function FuelTypesTab({ business, onUpdated }: WorkspacePageProps) {
  const [fuelTypes, setFuelTypes] = useState<string[]>(readFuelTypes(business.config) ?? []);
  const [newFuelType, setNewFuelType] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  function add(e: FormEvent) {
    e.preventDefault();
    const value = newFuelType.trim();
    if (!value) return;
    if (fuelTypes.some((fuelType) => fuelType.toLowerCase() === value.toLowerCase())) {
      setError("Fuel type already exists");
      return;
    }
    setFuelTypes((current) => [...current, value]);
    setNewFuelType("");
    setError("");
    setSaved(false);
  }

  function remove(fuelType: string) {
    setFuelTypes((current) => current.filter((item) => item !== fuelType));
    setSaved(false);
  }

  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const result = await crmApi.updateConfig(business.id, { ...business.config, fuelTypes });
      onUpdated(result.business);
      setSaved(true);
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="fuel-types-title">
      <h2 id="fuel-types-title" className="mb-1 font-semibold">Fuel types</h2>
      <p className="mb-4 text-sm text-slate-500">Fuel types this auto service can handle. New businesses start with gasoline, diesel, hybrid and electric.</p>
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {saved && <div className="mb-3 rounded-lg bg-green-50 p-3 text-sm text-green-700">Saved</div>}
      {fuelTypes.length === 0 && <p className="mb-3 text-sm text-slate-400">No fuel types yet</p>}
      <ul className="mb-4 divide-y divide-slate-100 rounded-lg border border-slate-200">
        {fuelTypes.map((fuelType) => (
          <li key={fuelType} className="flex items-center gap-3 p-3 text-sm">
            <span className="flex-1 font-medium">{fuelType}</span>
            <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${fuelType}`} onClick={() => remove(fuelType)}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="mb-4 flex gap-2">
        <input aria-label="New fuel type" maxLength={100} value={newFuelType} onChange={(e) => setNewFuelType(e.target.value)} className={inputClass} placeholder="Add new fuel type" />
        <Button type="submit" size="sm" variant="secondary"><Plus className="h-4 w-4" aria-hidden="true" /> Add</Button>
      </form>
      <Button type="button" size="sm" loading={saving} onClick={() => void save()}>Save fuel types</Button>
    </section>
  );
}
