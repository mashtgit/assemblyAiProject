import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "../../../../theme";
import { crmApi } from "../../api";
import type { Employee, Service } from "../../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";

function serviceNames(employee: Employee, catalog: Service[]): string {
  const names = new Map(catalog.map((service) => [service.id, service.name]));
  return (employee.services ?? [])
    .map((link) => names.get(link.serviceId) ?? link.serviceId)
    .join(", ");
}

export function EmployeesSection({ businessId }: { businessId: string }) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Employee | null>(null);
  const [name, setName] = useState("");
  const [specialization, setSpecialization] = useState("");
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoaded(false);
    setError("");
    Promise.all([crmApi.listEmployees(businessId), crmApi.listServices(businessId)])
      .then(([employeeResult, serviceResult]) => {
        if (!active) return;
        setEmployees(employeeResult.employees);
        setServices(serviceResult.services);
        setLoaded(true);
      })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [businessId]);

  function reset() {
    setEditing(null);
    setName("");
    setSpecialization("");
    setSelectedServiceIds([]);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    const data = {
      name: name.trim(),
      specialization: specialization.trim() || null,
      serviceIds: selectedServiceIds,
    };
    try {
      const result = editing
        ? await crmApi.updateEmployee(businessId, editing.id, data)
        : await crmApi.createEmployee(businessId, data);
      setEmployees((current) => editing
        ? current.map((employee) => employee.id === editing.id ? result.employee : employee)
        : [result.employee, ...current]);
      reset();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  async function remove(employee: Employee) {
    if (!confirm(`Delete employee ${employee.name}?`)) return;
    setError("");
    try {
      await crmApi.deleteEmployee(businessId, employee.id);
      setEmployees((current) => current.filter((item) => item.id !== employee.id));
      if (editing?.id === employee.id) reset();
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="employees-title">
      <h2 id="employees-title" className="mb-4 font-semibold">Employees</h2>
      <form onSubmit={save} className="mb-5 grid gap-3 md:grid-cols-2">
        <input aria-label="Employee name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} className={inputClass} placeholder="Name" />
        <input aria-label="Employee specialization" value={specialization} onChange={(e) => setSpecialization(e.target.value)} className={inputClass} placeholder="Specialization (optional)" />
        {services.length > 0 && (
          <fieldset className="md:col-span-2">
            <legend className="text-sm text-slate-500">Services</legend>
            <div className="mt-1 flex flex-wrap gap-4">
              {services.map((service) => (
                <label key={service.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    aria-label={service.name}
                    checked={selectedServiceIds.includes(service.id)}
                    onChange={() => setSelectedServiceIds((current) =>
                      current.includes(service.id)
                        ? current.filter((id) => id !== service.id)
                        : [...current, service.id])}
                  />
                  {service.name} · {service.durationMinutes} min
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="flex gap-2 md:col-span-2">
          <Button type="submit" size="sm" loading={saving}>{editing ? "Save employee" : "Add employee"}</Button>
          {editing && <Button type="button" size="sm" variant="secondary" onClick={reset}>Cancel</Button>}
        </div>
      </form>
      {loading && <p className="text-sm text-slate-400">Loading employees...</p>}
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loaded && !error && employees.length === 0 && <p className="text-sm text-slate-400">No employees yet</p>}
      {loaded && employees.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-slate-200 text-left text-slate-500"><th className="py-2 pr-4 font-medium">Name</th><th className="py-2 pr-4 font-medium">Specialization</th><th className="py-2 pr-4 font-medium">Services</th><th className="py-2 pr-4 font-medium">Status</th><th className="py-2 font-medium">Actions</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {employees.map((employee) => (
                <tr key={employee.id}>
                  <td className="py-3 pr-4 font-medium">{employee.name}</td>
                  <td className="py-3 pr-4 text-slate-500">{employee.specialization || "—"}</td>
                  <td className="py-3 pr-4 text-slate-500">{serviceNames(employee, services) || "—"}</td>
                  <td className="py-3 pr-4">
                    <span className={(employee.services?.length ?? 0) > 0 ? "text-green-700" : "text-slate-400"}>
                      {(employee.services?.length ?? 0) > 0 ? "Available" : "Not available"}
                    </span>
                  </td>
                  <td className="py-3"><div className="flex gap-1">
                    <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(employee); setName(employee.name); setSpecialization(employee.specialization ?? ""); setSelectedServiceIds(employee.services.map((s) => s.serviceId)); }}><Pencil className="h-4 w-4" aria-hidden="true" /> Edit</Button>
                    <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${employee.name}`} onClick={() => void remove(employee)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function ServicesSection({ businessId }: { businessId: string }) {
  const [services, setServices] = useState<Service[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Service | null>(null);
  const [name, setName] = useState("");
  const [duration, setDuration] = useState("30");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoaded(false);
    setError("");
    crmApi.listServices(businessId)
      .then((result) => {
        if (!active) return;
        setServices(result.services);
        setLoaded(true);
      })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [businessId]);

  function reset() {
    setEditing(null);
    setName("");
    setDuration("30");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    const data = { name: name.trim(), durationMinutes: Number(duration) };
    try {
      const result = editing
        ? await crmApi.updateService(businessId, editing.id, data)
        : await crmApi.createService(businessId, data);
      setServices((current) => editing
        ? current.map((service) => service.id === editing.id ? result.service : service)
        : [result.service, ...current]);
      reset();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  async function remove(service: Service) {
    if (!confirm(`Delete service ${service.name}?`)) return;
    setError("");
    try {
      await crmApi.deleteService(businessId, service.id);
      setServices((current) => current.filter((item) => item.id !== service.id));
      if (editing?.id === service.id) reset();
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="services-title">
      <h2 id="services-title" className="mb-4 font-semibold">Services</h2>
      <form onSubmit={save} className="mb-5 grid gap-3 md:grid-cols-2">
        <input aria-label="Service name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} className={inputClass} placeholder="Name" />
        <label className="text-sm text-slate-500">Duration (minutes)
          <input aria-label="Service duration" type="number" required min={5} max={600} step={1} value={duration} onChange={(e) => setDuration(e.target.value)} className={`${inputClass} mt-1`} />
        </label>
        <div className="flex gap-2 md:col-span-2">
          <Button type="submit" size="sm" loading={saving}>{editing ? "Save service" : "Add service"}</Button>
          {editing && <Button type="button" size="sm" variant="secondary" onClick={reset}>Cancel</Button>}
        </div>
      </form>
      {loading && <p className="text-sm text-slate-400">Loading services...</p>}
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loaded && !error && services.length === 0 && <p className="text-sm text-slate-400">No services yet</p>}
      {loaded && services.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-slate-200 text-left text-slate-500"><th className="py-2 pr-4 font-medium">Name</th><th className="py-2 pr-4 font-medium">Duration</th><th className="py-2 font-medium">Actions</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {services.map((service) => (
                <tr key={service.id}>
                  <td className="py-3 pr-4 font-medium">{service.name}</td>
                  <td className="py-3 pr-4 text-slate-500">{service.durationMinutes} min</td>
                  <td className="py-3"><div className="flex gap-1">
                    <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(service); setName(service.name); setDuration(String(service.durationMinutes)); }}><Pencil className="h-4 w-4" aria-hidden="true" /> Edit</Button>
                    <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${service.name}`} onClick={() => void remove(service)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

