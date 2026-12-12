import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../api";
import { dayKey, formatSlotLabel, inputValueToIso, isoToLocalInputValue } from "../../time";
import type { Appointment, Business, Contact, Employee, Service, TreatmentRecord } from "../../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
const emptyDraft = { contactId: "", appointmentId: "", employeeId: "", serviceId: "", notes: "", performedAt: "" };

export default function TreatmentsTab({ business }: { business: Business }) {
  const businessId = business.id;
  const timeZone = business.config.timezone;
  const [treatments, setTreatments] = useState<TreatmentRecord[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<TreatmentRecord | null>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoaded(false);
    setError("");
    Promise.all([
      crmApi.listTreatments(businessId),
      crmApi.listContacts(businessId, ""),
      crmApi.listEmployees(businessId),
      crmApi.listServices(businessId),
    ])
      .then(([t, c, e, s]) => {
        if (!active) return;
        setTreatments(t.treatments);
        setContacts(c.contacts);
        setEmployees(e.employees);
        setServices(s.services);
        setLoaded(true);
      })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [businessId]);

  // Appointment options are auxiliary: filtered to the chosen contact and
  // loaded separately so a failure here never blanks the whole tab.
  useEffect(() => {
    let active = true;
    if (!draft.contactId) {
      setAppointments([]);
      return;
    }
    crmApi.listAppointments(businessId, { contactId: draft.contactId })
      .then((r) => { if (active) setAppointments(r.appointments ?? []); })
      .catch(() => { if (active) setAppointments([]); });
    return () => { active = false; };
  }, [businessId, draft.contactId]);

  const nameOf = (items: { id: string; name: string }[], id: string | null) =>
    id ? items.find((i) => i.id === id)?.name ?? id : null;

  function edit(treatment: TreatmentRecord) {
    setEditing(treatment);
    setDraft({
      contactId: treatment.contactId,
      appointmentId: treatment.appointmentId ?? "",
      employeeId: treatment.employeeId ?? "",
      serviceId: treatment.serviceId ?? "",
      notes: treatment.notes ?? "",
      performedAt: treatment.performedAt ? isoToLocalInputValue(treatment.performedAt, timeZone) : "",
    });
    setError("");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    const data = {
      contactId: draft.contactId,
      appointmentId: draft.appointmentId || null,
      employeeId: draft.employeeId || null,
      serviceId: draft.serviceId || null,
      notes: draft.notes.trim() || null,
      performedAt: draft.performedAt ? inputValueToIso(draft.performedAt, timeZone, editing?.performedAt ?? null) : null,
    };
    try {
      const result = editing
        ? await crmApi.updateTreatment(businessId, editing.id, data)
        : await crmApi.createTreatment(businessId, data);
      setTreatments((current) => editing
        ? current.map((t) => t.id === editing.id ? result.treatment : t)
        : [result.treatment, ...current]);
      setEditing(null);
      setDraft(emptyDraft);
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  async function remove(treatment: TreatmentRecord) {
    if (!confirm("Delete this treatment record?")) return;
    setError("");
    try {
      await crmApi.deleteTreatment(businessId, treatment.id);
      setTreatments((current) => current.filter((t) => t.id !== treatment.id));
      if (editing?.id === treatment.id) {
        setEditing(null);
        setDraft(emptyDraft);
      }
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  return (
    <section aria-labelledby="treatments-title">
      <h2 id="treatments-title" className="mb-3 font-semibold">Treatments</h2>
      {loading && <p className="text-sm text-slate-400">Loading treatments...</p>}
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loaded && !error && treatments.length === 0 && <p className="mb-3 text-sm text-slate-400">No treatments yet</p>}
      {loaded && treatments.length > 0 && (
        <ul className="mb-4 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {treatments.map((treatment) => (
            <li key={treatment.id} className="flex items-center gap-3 p-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{treatment.notes || "Treatment"}</p>
                <p className="text-slate-500">
                  {nameOf(contacts, treatment.contactId)}
                  {nameOf(employees, treatment.employeeId) ? ` · ${nameOf(employees, treatment.employeeId)}` : ""}
                  {nameOf(services, treatment.serviceId) ? ` · ${nameOf(services, treatment.serviceId)}` : ""}
                  {treatment.performedAt ? ` · ${new Date(treatment.performedAt).toLocaleDateString()}` : ""}
                </p>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => edit(treatment)}>
                <Pencil className="h-4 w-4" aria-hidden="true" /> Edit
              </Button>
              <Button type="button" size="sm" variant="ghost" aria-label="Delete treatment" onClick={() => void remove(treatment)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={save} className="grid gap-3 md:grid-cols-2">
        <select aria-label="Treatment contact" required value={draft.contactId} onChange={(e) => setDraft({ ...draft, contactId: e.target.value })} className={inputClass}>
          <option value="" disabled>Select contact</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select aria-label="Treatment appointment" value={draft.appointmentId} onChange={(e) => setDraft({ ...draft, appointmentId: e.target.value })} className={inputClass}>
          <option value="">No appointment</option>
          {appointments.map((a) => <option key={a.id} value={a.id}>{dayKey(a.startsAt, timeZone)} {formatSlotLabel(a.startsAt, timeZone)}</option>)}
        </select>
        <input aria-label="Treatment performed at" type="datetime-local" value={draft.performedAt} onChange={(e) => setDraft({ ...draft, performedAt: e.target.value })} className={inputClass} />
        <select aria-label="Treatment employee" value={draft.employeeId} onChange={(e) => setDraft({ ...draft, employeeId: e.target.value })} className={inputClass}>
          <option value="">No employee</option>
          {employees.map((emp) => <option key={emp.id} value={emp.id}>{emp.name}</option>)}
        </select>
        <select aria-label="Treatment service" value={draft.serviceId} onChange={(e) => setDraft({ ...draft, serviceId: e.target.value })} className={inputClass}>
          <option value="">No service</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input aria-label="Treatment notes" maxLength={2000} value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} className={inputClass + " md:col-span-2"} placeholder="Notes (optional)" />
        <div className="flex gap-2 md:col-span-2">
          <Button type="submit" size="sm" loading={saving}><Plus className="h-4 w-4" aria-hidden="true" /> {editing ? "Save treatment" : "Add treatment"}</Button>
          {editing && <Button type="button" size="sm" variant="secondary" onClick={() => { setEditing(null); setDraft(emptyDraft); }}>Cancel</Button>}
        </div>
      </form>
    </section>
  );
}
