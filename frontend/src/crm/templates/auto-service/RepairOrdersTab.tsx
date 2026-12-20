import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../core/api";
import { autoServiceApi } from "./api";
import { dayKey, formatSlotLabel } from "../../core/time";
import type { Appointment, Contact } from "../../core/types";
import type { RepairOrder, Vehicle } from "./types";
import type { WorkspacePageProps } from "../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
const emptyDraft = { contactId: "", vehicleId: "", appointmentId: "", number: "", status: "open", complaint: "", workSummary: "" };

export default function RepairOrdersTab({ business }: WorkspacePageProps) {
  const businessId = business.id;
  const timeZone = business.config.timezone;
  const [orders, setOrders] = useState<RepairOrder[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<RepairOrder | null>(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoaded(false);
    setError("");
    Promise.all([
      autoServiceApi.listRepairOrders(businessId),
      crmApi.listContacts(businessId, ""),
      autoServiceApi.listVehicles(businessId),
    ])
      .then(([o, c, v]) => {
        if (!active) return;
        setOrders(o.repairOrders);
        setContacts(c.contacts);
        setVehicles(v.vehicles);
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

  const contactName = (id: string) => contacts.find((c) => c.id === id)?.name ?? id;
  const vehicleName = (id: string) => {
    const v = vehicles.find((item) => item.id === id);
    return v ? `${v.make} ${v.model}` : id;
  };

  function edit(order: RepairOrder) {
    setEditing(order);
    setDraft({
      contactId: order.contactId,
      vehicleId: order.vehicleId,
      appointmentId: order.appointmentId ?? "",
      number: order.number,
      status: order.status,
      complaint: order.complaint ?? "",
      workSummary: order.workSummary ?? "",
    });
    setError("");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    const data = {
      contactId: draft.contactId,
      vehicleId: draft.vehicleId,
      appointmentId: draft.appointmentId || null,
      number: draft.number.trim(),
      status: draft.status.trim() || "open",
      complaint: draft.complaint.trim() || null,
      workSummary: draft.workSummary.trim() || null,
    };
    try {
      const result = editing
        ? await autoServiceApi.updateRepairOrder(businessId, editing.id, data)
        : await autoServiceApi.createRepairOrder(businessId, data);
      setOrders((current) => editing
        ? current.map((o) => o.id === editing.id ? result.repairOrder : o)
        : [result.repairOrder, ...current]);
      setEditing(null);
      setDraft(emptyDraft);
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  async function remove(order: RepairOrder) {
    if (!confirm(`Delete repair order ${order.number}?`)) return;
    setError("");
    try {
      await autoServiceApi.deleteRepairOrder(businessId, order.id);
      setOrders((current) => current.filter((o) => o.id !== order.id));
      if (editing?.id === order.id) {
        setEditing(null);
        setDraft(emptyDraft);
      }
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  return (
    <section aria-labelledby="repair-orders-title">
      <h2 id="repair-orders-title" className="mb-3 font-semibold">Repair orders</h2>
      {loading && <p className="text-sm text-slate-400">Loading repair orders...</p>}
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loaded && !error && orders.length === 0 && <p className="mb-3 text-sm text-slate-400">No repair orders yet</p>}
      {loaded && orders.length > 0 && (
        <ul className="mb-4 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {orders.map((order) => (
            <li key={order.id} className="flex items-center gap-3 p-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{order.number} <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs">{order.status}</span></p>
                <p className="text-slate-500">{contactName(order.contactId)} · {vehicleName(order.vehicleId)}{order.complaint ? ` · ${order.complaint}` : ""}</p>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => edit(order)}>
                <Pencil className="h-4 w-4" aria-hidden="true" /> Edit
              </Button>
              <Button type="button" size="sm" variant="ghost" aria-label={`Delete repair order ${order.number}`} onClick={() => void remove(order)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={save} className="grid gap-3 md:grid-cols-2">
        <select aria-label="Repair order contact" required value={draft.contactId} onChange={(e) => setDraft({ ...draft, contactId: e.target.value })} className={inputClass}>
          <option value="" disabled>Select contact</option>
          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select aria-label="Repair order vehicle" required value={draft.vehicleId} onChange={(e) => setDraft({ ...draft, vehicleId: e.target.value })} className={inputClass}>
          <option value="" disabled>Select vehicle</option>
          {vehicles.map((v) => <option key={v.id} value={v.id}>{v.make} {v.model}</option>)}
        </select>
        <select aria-label="Repair order appointment" value={draft.appointmentId} onChange={(e) => setDraft({ ...draft, appointmentId: e.target.value })} className={inputClass}>
          <option value="">No appointment</option>
          {appointments.map((a) => <option key={a.id} value={a.id}>{dayKey(a.startsAt, timeZone)} {formatSlotLabel(a.startsAt, timeZone)}</option>)}
        </select>
        <input aria-label="Repair order number" required maxLength={50} value={draft.number} onChange={(e) => setDraft({ ...draft, number: e.target.value })} className={inputClass} placeholder="Number" />
        <input aria-label="Repair order status" maxLength={30} value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })} className={inputClass} placeholder="Status" />
        <input aria-label="Repair order complaint" maxLength={2000} value={draft.complaint} onChange={(e) => setDraft({ ...draft, complaint: e.target.value })} className={inputClass} placeholder="Complaint (optional)" />
        <input aria-label="Repair order work summary" maxLength={2000} value={draft.workSummary} onChange={(e) => setDraft({ ...draft, workSummary: e.target.value })} className={inputClass} placeholder="Work summary (optional)" />
        <div className="flex gap-2 md:col-span-2">
          <Button type="submit" size="sm" loading={saving}><Plus className="h-4 w-4" aria-hidden="true" /> {editing ? "Save repair order" : "Add repair order"}</Button>
          {editing && <Button type="button" size="sm" variant="secondary" onClick={() => { setEditing(null); setDraft(emptyDraft); }}>Cancel</Button>}
        </div>
      </form>
    </section>
  );
}
