import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../core/api";
import { autoServiceApi } from "./api";
import { readFuelTypes } from "./config";
import type { Business, Contact } from "../../core/types";
import type { Vehicle } from "./types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
const emptyVehicle = { make: "", model: "", fuel: "", plate: "" };

export default function VehiclesSection({ business, contact }: { business: Business; contact: Contact }) {
  const [allowed, setAllowed] = useState(false);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [draft, setDraft] = useState(emptyVehicle);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    crmApi.listModules(business.id)
      .then((r) => { if (active) setAllowed(r.modules.some((m) => m.key === "vehicles" && m.allowed)); })
      .catch(() => { if (active) setAllowed(false); });
    return () => { active = false; };
  }, [business.id]);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setLoading(true);
    setLoaded(false);
    setError("");
    autoServiceApi.listVehicles(business.id, contact.id)
      .then((result) => {
        if (!active) return;
        setVehicles(result.vehicles);
        setLoaded(true);
      })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [business.id, contact.id, allowed]);

  const fuelTypes = readFuelTypes(business.config) ?? [];

  function edit(vehicle: Vehicle) {
    setEditing(vehicle);
    setDraft({ make: vehicle.make, model: vehicle.model, fuel: vehicle.fuel ?? "", plate: vehicle.plate ?? "" });
    setError("");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    const data = {
      contactId: contact.id,
      make: draft.make.trim(),
      model: draft.model.trim(),
      fuel: draft.fuel,
      plate: draft.plate.trim() || null,
    };
    try {
      const result = editing
        ? await autoServiceApi.updateVehicle(business.id, editing.id, data)
        : await autoServiceApi.createVehicle(business.id, data);
      setVehicles((current) => editing
        ? current.map((vehicle) => vehicle.id === editing.id ? result.vehicle : vehicle)
        : [result.vehicle, ...current]);
      setEditing(null);
      setDraft(emptyVehicle);
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  async function remove(vehicle: Vehicle) {
    if (!confirm(`Delete ${vehicle.make} ${vehicle.model}?`)) return;
    setError("");
    try {
      await autoServiceApi.deleteVehicle(business.id, vehicle.id);
      setVehicles((current) => current.filter((item) => item.id !== vehicle.id));
      if (editing?.id === vehicle.id) {
        setEditing(null);
        setDraft(emptyVehicle);
      }
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  if (!allowed) return null;

  return (
    <section className="mt-5 border-t border-slate-200 pt-5" aria-labelledby="vehicles-title">
      <h3 id="vehicles-title" className="mb-3 font-semibold">Vehicles</h3>
      {loading && <p className="text-sm text-slate-400">Loading vehicles...</p>}
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loaded && !error && vehicles.length === 0 && <p className="mb-3 text-sm text-slate-400">No vehicles yet</p>}
      {loaded && vehicles.length > 0 && (
        <ul className="mb-4 divide-y divide-slate-100 rounded-lg border border-slate-200">
          {vehicles.map((vehicle) => (
            <li key={vehicle.id} className="flex items-center gap-3 p-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{vehicle.make} {vehicle.model}</p>
                <p className="text-slate-500">{vehicle.fuel ? `${vehicle.fuel} · ` : ""}{vehicle.plate || "No plate"}</p>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => edit(vehicle)}>
                <Pencil className="h-4 w-4" aria-hidden="true" /> Edit
              </Button>
              <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${vehicle.make} ${vehicle.model}`} onClick={() => void remove(vehicle)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={save} className="grid gap-3 md:grid-cols-3">
        <input aria-label="Vehicle make" required maxLength={100} value={draft.make} onChange={(e) => setDraft({ ...draft, make: e.target.value })} className={inputClass} placeholder="Make" />
        <input aria-label="Vehicle model" required maxLength={100} value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} className={inputClass} placeholder="Model" />
        <div>
          <select aria-label="Vehicle fuel type" required value={draft.fuel} onChange={(e) => setDraft({ ...draft, fuel: e.target.value })} className={inputClass}>
            <option value="" disabled>Select fuel type</option>
            {draft.fuel && !fuelTypes.includes(draft.fuel) && <option value={draft.fuel}>{draft.fuel}</option>}
            {fuelTypes.map((fuel) => <option key={fuel} value={fuel}>{fuel}</option>)}
          </select>
          {fuelTypes.length === 0 && <p className="mt-1 text-sm text-slate-400">No fuel types configured - add them in the Fuel types section</p>}
        </div>
        <input aria-label="Vehicle plate" maxLength={20} value={draft.plate} onChange={(e) => setDraft({ ...draft, plate: e.target.value })} className={inputClass} placeholder="Plate (optional)" />
        <div className="flex gap-2 md:col-span-3">
          <Button type="submit" size="sm" loading={saving}><Plus className="h-4 w-4" aria-hidden="true" /> {editing ? "Save vehicle" : "Add vehicle"}</Button>
          {editing && <Button type="button" size="sm" variant="secondary" onClick={() => { setEditing(null); setDraft(emptyVehicle); }}>Cancel</Button>}
        </div>
      </form>
    </section>
  );
}
