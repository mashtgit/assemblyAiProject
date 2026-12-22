import { useEffect, useState } from "react";
import { Button } from "../../../theme";
import { autoServiceApi } from "./api";
import { isFuelServiceable, isMakeServiceable, readFuelTypes } from "./config";
import type { Vehicle } from "./types";
import type { AppointmentFormFieldsProps } from "../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";

export default function AppointmentsFields({
  business,
  contactId,
  values,
  onChange,
  disabled,
  modules,
}: AppointmentFormFieldsProps) {
  const allowed = modules.some((m) => m.key === "vehicles" && m.allowed);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [fuel, setFuel] = useState("");
  const [plate, setPlate] = useState("");
  const [creatingBusy, setCreatingBusy] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setLoading(true);
    setError("");
    autoServiceApi.listVehicles(business.id)
      .then((result) => { if (active) setVehicles(result.vehicles); })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [business.id, allowed]);

  if (!allowed) return null;

  const vehicleId = (values.vehicleId as string | undefined) ?? "";
  const contactVehicles = vehicles.filter(
    (vehicle) => vehicle.contactId === contactId && isMakeServiceable(business.config, vehicle.make) && isFuelServiceable(business.config, vehicle.fuel),
  );
  const fuelTypes = readFuelTypes(business.config) ?? [];

  function cancel() {
    setCreating(false);
    setMake("");
    setModel("");
    setFuel("");
    setPlate("");
  }

  async function createVehicle() {
    if (!contactId) return;
    setCreatingBusy(true);
    setError("");
    try {
      const result = await autoServiceApi.createVehicle(business.id, {
        contactId,
        make: make.trim(),
        model: model.trim(),
        fuel,
        plate: plate.trim() || null,
      });
      const vehicle = result.vehicle;
      setVehicles((current) => [...current, vehicle]);
      onChange({ ...values, vehicleId: vehicle.id });
      cancel();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setCreatingBusy(false);
    }
  }

  return (
    <>
      <div className="flex items-end gap-2">
        <label className="shrink-0 text-sm font-medium">Vehicle
          <select
            disabled={disabled}
            value={vehicleId}
            onChange={(e) => onChange({ ...values, vehicleId: e.target.value })}
            className={`${inputClass} mt-1`}
          >
            {contactVehicles.map((vehicle) => (
              <option key={vehicle.id} value={vehicle.id}>
                {vehicle.make} {vehicle.model}{vehicle.plate ? ` · ${vehicle.plate}` : ""}
              </option>
            ))}
          </select>
        </label>
        {!creating && contactId && (
          <Button type="button" size="sm" onClick={() => setCreating(true)} disabled={disabled || creatingBusy}>Add vehicle</Button>
        )}
      </div>
      {loading && <p className="text-sm text-slate-400">Loading vehicles...</p>}
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {creating && contactId && (
        <div className="mt-2 rounded-lg border border-slate-200 bg-white p-3 md:col-span-2">
          <p className="mb-2 text-sm font-medium">New vehicle</p>
          <div className="grid gap-2 md:grid-cols-3">
            <label className="text-sm font-medium">Make
              <input required value={make} onChange={(e) => setMake(e.target.value)} className={inputClass} placeholder="Make" />
            </label>
            <label className="text-sm font-medium">Model
              <input required value={model} onChange={(e) => setModel(e.target.value)} className={inputClass} placeholder="Model" />
            </label>
            <label className="text-sm font-medium">Fuel type
              <select aria-label="Vehicle fuel type" required value={fuel} onChange={(e) => setFuel(e.target.value)} className={inputClass}>
                <option value="" disabled>Select fuel type</option>
                {fuelTypes.map((fuelType) => <option key={fuelType} value={fuelType}>{fuelType}</option>)}
              </select>
              {fuelTypes.length === 0 && <span className="mt-1 block text-sm font-normal text-slate-400">No fuel types configured - add them in the Fuel types section</span>}
            </label>
            <label className="text-sm font-medium">Plate
              <input value={plate} onChange={(e) => setPlate(e.target.value)} className={inputClass} placeholder="Plate (optional)" />
            </label>
          </div>
          <div className="mt-2 flex gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={cancel} disabled={creatingBusy}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void createVehicle()} disabled={disabled || creatingBusy || !make || !model || !fuel}>Create</Button>
          </div>
        </div>
      )}
    </>
  );
}
