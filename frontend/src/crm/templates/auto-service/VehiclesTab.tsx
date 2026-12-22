import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../core/api";
import { autoServiceApi } from "./api";
import { readFuelTypes } from "./config";
import type { Contact } from "../../core/types";
import type { Vehicle } from "./types";
import type { WorkspacePageProps } from "../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
const emptyDraft = { contactId: "", make: "", model: "", fuel: "", plate: "" };

export default function VehiclesTab({ business }: WorkspacePageProps) {
  const businessId = business.id;
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoaded(false);
    setError("");
    Promise.all([autoServiceApi.listVehicles(businessId), crmApi.listContacts(businessId, "")])
      .then(([v, c]) => {
        if (!active) return;
        setVehicles(v.vehicles);
        setContacts(c.contacts);
        setLoaded(true);
      })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [businessId]);

  const contactName = (id: string) => contacts.find((c) => c.id === id)?.name ?? id;

  const fuelTypes = readFuelTypes(business.config) ?? [];

  function edit(vehicle: Vehicle) {
    setEditing(vehicle);
    setDraft({ contactId: vehicle.contactId, make: vehicle.make, model: vehicle.model, fuel: vehicle.fuel ?? "", plate: vehicle.plate ?? "" });
    setError("");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    const data = {
      contactId: draft.contactId,
      make: draft.make.trim(),
      model: draft.model.trim(),
      fuel: draft.fuel,
      plate: draft.plate.trim() || null,
    };
    try {
      const result = editing
        ? await autoServiceApi.updateVehicle(businessId, editing.id, data)
        : await autoServiceApi.createVehicle(businessId, data);
      setVehicles((current) => editing
        ? current.map((v) => v.id === editing.id ? result.vehicle : v)
        : [result.vehicle, ...current]);
      setEditing(null);
      setDraft(emptyDraft);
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
      await autoServiceApi.deleteVehicle(businessId, vehicle.id);
      setVehicles((current) => current.filter((v) => v.id !== vehicle.id));
      if (editing?.id === vehicle.id) {
        setEditing(null);
        setDraft(emptyDraft);
      }
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  return (
    <section aria-labelledby="vehicles-page-title">
      <h2 id="vehicles-page-title" className="mb-3 font-semibold">Vehicles</h2>
      {loading && <p className="text-sm text-slate-400">Loading vehicles...</p>}
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loaded && !error && vehicles.length === 0 && <p className="mb-3 text-sm text-slate-400">No vehicles yet</p>}
      {loaded && vehicles.length > 0 && (
        <ul className="mb-4 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {vehicles.map((vehicle) => (
            <li key={vehicle.id} className="flex items-center gap-3 p-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{vehicle.make} {vehicle.model}</p>
                <p className="text-slate-500">{contactName(vehicle.contactId)}{vehicle.fuel ? ` · ${vehicle.fuel}` : ""}{vehicle.plate ? ` · ${vehicle.plate}` : ""}</p>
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
      <form onSubmit={save} className="grid gap-3 md:grid-cols-2">
        <select aria-label="Vehicle contact" required value={draft.contactId} onChange={(e) => setDraft({ ...draft, contactId: e.target.value })} className={inputClass}>
          <option value="" disabled>Select contact</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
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
        <div className="flex gap-2 md:col-span-2">
          <Button type="submit" size="sm" loading={saving}><Plus className="h-4 w-4" aria-hidden="true" /> {editing ? "Save vehicle" : "Add vehicle"}</Button>
          {editing && <Button type="button" size="sm" variant="secondary" onClick={() => { setEditing(null); setDraft(emptyDraft); }}>Cancel</Button>}
        </div>
      </form>
    </section>
  );
}
