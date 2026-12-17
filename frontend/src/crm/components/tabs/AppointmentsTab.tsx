import { useEffect, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../api";
import { eligibleEmployees } from "../../employee-filter";
import { formatSlotLabel, zonedDateTimeToIso } from "../../time";
import type { Appointment, Business, Contact, Employee, Service, Slot, Vehicle } from "../../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
type AppointmentFilters = { from?: string; to?: string; employeeId?: string; status?: string };

export default function AppointmentsTab({ business }: { business: Business }) {
  const timeZone = business.config.timezone;
  const [vehiclesEnabled, setVehiclesEnabled] = useState(false);
  const initialStatus = business.config.statuses.find((status) => status.kind === "active")?.key
    ?? business.config.statuses[0]?.key ?? "";

  const [contacts, setContacts] = useState<Contact[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [referenceLoading, setReferenceLoading] = useState(true);
  const [referenceLoaded, setReferenceLoaded] = useState(false);
  const [referenceError, setReferenceError] = useState("");

  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listLoaded, setListLoaded] = useState(false);
  const [listError, setListError] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [filters, setFilters] = useState<AppointmentFilters>({});

  const [contactId, setContactId] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [status, setStatus] = useState(initialStatus);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsLoaded, setSlotsLoaded] = useState(false);
  const [slotsError, setSlotsError] = useState("");
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const [slotRefresh, setSlotRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const slotDay = startsAt.slice(0, 10);

  useEffect(() => {
    let active = true;
    setReferenceLoading(true);
    setReferenceLoaded(false);
    setReferenceError("");
    (async () => {
      const [contactResult, employeeResult, serviceResult, modulesResult] = await Promise.all([
        crmApi.listContacts(business.id),
        crmApi.listEmployees(business.id),
        crmApi.listServices(business.id),
        crmApi.listModules(business.id).catch(() => null),
      ]);
      if (!active) return;
      const allowed = modulesResult?.modules.some((m) => m.key === "vehicles" && m.allowed) ?? false;
      setVehiclesEnabled(allowed);
      const vehicleResult = allowed ? await crmApi.listVehicles(business.id) : { vehicles: [] as Vehicle[] };
      if (!active) return;
      setContacts(contactResult.contacts);
      setEmployees(employeeResult.employees);
      setServices(serviceResult.services);
      setVehicles(vehicleResult.vehicles);
      setReferenceLoaded(true);
    })()
      .catch((e) => { if (active) setReferenceError(String((e as Error).message)); })
      .finally(() => { if (active) setReferenceLoading(false); });
    return () => { active = false; };
  }, [business.id]);

  useEffect(() => {
    let active = true;
    setListLoading(true);
    setListLoaded(false);
    setListError("");
    crmApi.listAppointments(business.id, filters)
      .then((result) => {
        if (!active) return;
        setAppointments(result.appointments);
        setListLoaded(true);
      })
      .catch((e) => { if (active) setListError(String((e as Error).message)); })
      .finally(() => { if (active) setListLoading(false); });
    return () => { active = false; };
  }, [business.id, filters]);

  useEffect(() => {
    setSelectedSlot(null);
    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(slotDay)) {
      setSlots([]);
      setSlotsLoading(false);
      setSlotsLoaded(false);
      setSlotsError("");
      return;
    }
    let active = true;
    setSlots([]);
    setSlotsLoading(true);
    setSlotsLoaded(false);
    setSlotsError("");
    crmApi.listSlots(business.id, slotDay, employeeId, serviceId || undefined)
      .then((result) => {
        if (!active) return;
        setSlots(result.slots);
        setSlotsLoaded(true);
      })
      .catch((e) => { if (active) setSlotsError(String((e as Error).message)); })
      .finally(() => { if (active) setSlotsLoading(false); });
    return () => { active = false; };
  }, [business.id, slotDay, employeeId, serviceId, slotRefresh]);

  function applyFilters(e: FormEvent) {
    e.preventDefault();
    setListError("");
    try {
      setFilters({
        from: from ? zonedDateTimeToIso(`${from}T00:00`, timeZone) : undefined,
        to: to ? zonedDateTimeToIso(`${to}T23:59`, timeZone) : undefined,
        employeeId: employeeFilter || undefined,
        status: statusFilter || undefined,
      });
    } catch {
      setListError("Enter valid filter dates");
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError("");
    try {
      let range = selectedSlot;
      if (!range) {
        const startIso = zonedDateTimeToIso(startsAt, timeZone);
        const endIso = zonedDateTimeToIso(endsAt, timeZone);
        if (new Date(endIso) <= new Date(startIso)) {
          setFormError("End must be after start");
          return;
        }
        range = { startsAt: startIso, endsAt: endIso };
      }
      await crmApi.createAppointment(business.id, {
        contactId,
        employeeId: employeeId || null,
        serviceId: serviceId || null,
        vehicleId: vehiclesEnabled ? vehicleId || null : null,
        status,
        startsAt: range.startsAt,
        endsAt: range.endsAt,
      });
      setContactId("");
      setEmployeeId("");
      setServiceId("");
      setVehicleId("");
      setStartsAt("");
      setEndsAt("");
      setSelectedSlot(null);
      setStatus(initialStatus);
      setFilters((current) => ({ ...current }));
    } catch (e) {
      const error = e as Error & { code?: string; httpStatus?: number };
      if (error.httpStatus === 409 && error.code === "slot_taken") {
        setFormError("This time slot is already taken (409 slot_taken). Choose another free slot.");
        setSlotRefresh((value) => value + 1);
      } else {
        setFormError(String(error.message));
      }
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(appointment: Appointment, nextStatus: string) {
    if (nextStatus === appointment.status) return;
    setBusyId(appointment.id);
    setListError("");
    try {
      const result = await crmApi.updateAppointment(business.id, appointment.id, { status: nextStatus });
      setAppointments((current) => filters.status && nextStatus !== filters.status
        ? current.filter((item) => item.id !== appointment.id)
        : current.map((item) => item.id === appointment.id ? result.appointment : item));
    } catch (e) {
      setListError(String((e as Error).message));
    } finally {
      setBusyId(null);
    }
  }

  async function remove(appointment: Appointment) {
    if (!confirm("Delete this appointment?")) return;
    setBusyId(appointment.id);
    setListError("");
    try {
      await crmApi.deleteAppointment(business.id, appointment.id);
      setAppointments((current) => current.filter((item) => item.id !== appointment.id));
    } catch (e) {
      setListError(String((e as Error).message));
    } finally {
      setBusyId(null);
    }
  }

  const contactName = (id: string) => contacts.find((contact) => contact.id === id)?.name ?? "—";
  const employeeName = (id: string | null) => employees.find((employee) => employee.id === id)?.name ?? "—";
  const serviceName = (id: string | null) => services.find((service) => service.id === id)?.name ?? "—";
  const vehicleName = (id: string | null) => {
    const vehicle = vehicles.find((item) => item.id === id);
    return vehicle ? `${vehicle.make} ${vehicle.model}${vehicle.plate ? ` · ${vehicle.plate}` : ""}` : "—";
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="new-appointment-title">
        <h2 id="new-appointment-title" className="mb-4 font-semibold">New appointment</h2>
        {referenceLoading && <p className="mb-3 text-sm text-slate-400">Loading contacts and staff...</p>}
        {referenceError && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{referenceError}</div>}
        {formError && <div role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{formError}</div>}
        <form onSubmit={create} className="grid gap-4 md:grid-cols-2">
          <label className="text-sm font-medium">Contact
            <select required value={contactId} onChange={(e) => { setContactId(e.target.value); setVehicleId(""); }} className={`${inputClass} mt-1`}>
              <option value="">Select contact</option>
              {contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name} · {contact.phone}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Employee
            <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className={`${inputClass} mt-1`}>
              <option value="">Unassigned</option>
              {eligibleEmployees(employees, serviceId).map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Service
            <select
              value={serviceId}
              onChange={(e) => {
                const next = e.target.value;
                setServiceId(next);
                // A selected employee ineligible for the new service falls back to Unassigned.
                if (employeeId && !eligibleEmployees(employees, next).some((emp) => emp.id === employeeId)) {
                  setEmployeeId("");
                }
              }}
              className={`${inputClass} mt-1`}
            >
              <option value="">No service</option>
              {services.map((service) => <option key={service.id} value={service.id}>{service.name} · {service.durationMinutes} min</option>)}
            </select>
          </label>
          {vehiclesEnabled && (
            <label className="text-sm font-medium">Vehicle
              <select value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} className={`${inputClass} mt-1`}>
                <option value="">No vehicle</option>
                {vehicles.filter((vehicle) => vehicle.contactId === contactId).map((vehicle) => (
                  <option key={vehicle.id} value={vehicle.id}>{vehicle.make} {vehicle.model}{vehicle.plate ? ` · ${vehicle.plate}` : ""}</option>
                ))}
              </select>
            </label>
          )}
          <label className="text-sm font-medium">Starts at
            <input aria-label="Appointment starts at" type="datetime-local" step={60} required value={startsAt} onChange={(e) => { setStartsAt(e.target.value); setSelectedSlot(null); }} className={`${inputClass} mt-1`} />
          </label>
          <label className="text-sm font-medium">Ends at
            <input aria-label="Appointment ends at" type="datetime-local" step={60} required={!selectedSlot} value={endsAt} onChange={(e) => { setEndsAt(e.target.value); setSelectedSlot(null); }} className={`${inputClass} mt-1`} />
          </label>
          <label className="text-sm font-medium">Status
            <select required value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputClass} mt-1`}>
              {business.config.statuses.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
          </label>
          {employeeId && /^\d{4}-\d{2}-\d{2}$/.test(slotDay) && (
            <div className="md:col-span-2">
              <label className="text-sm font-medium">Free slots
                <select
                  aria-label="Free slots"
                  value={selectedSlot?.startsAt ?? ""}
                  disabled={slotsLoading || !slotsLoaded || slots.length === 0}
                  onChange={(e) => { setSelectedSlot(slots.find((slot) => slot.startsAt === e.target.value) ?? null); setFormError(""); }}
                  className={`${inputClass} mt-1`}
                >
                  <option value="">Use manual start/end above</option>
                  {slots.map((slot) => (
                    <option key={slot.startsAt} value={slot.startsAt}>
                      {formatSlotLabel(slot.startsAt, timeZone)}–{formatSlotLabel(slot.endsAt, timeZone)}
                    </option>
                  ))}
                </select>
              </label>
              {slotsLoading && <p className="mt-1 text-sm text-slate-400">Loading free slots...</p>}
              {slotsError && <p className="mt-1 text-sm text-red-700">{slotsError}</p>}
              {slotsLoaded && !slotsError && slots.length === 0 && <p className="mt-1 text-sm text-slate-400">No free slots for this day and employee</p>}
              {selectedSlot && <p className="mt-1 text-sm text-green-700">The selected free slot will be used instead of the manual start/end times.</p>}
            </div>
          )}
          <div className="md:col-span-2">
            <Button type="submit" size="sm" loading={saving} disabled={!referenceLoaded || !contactId || !status}>Create appointment</Button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="appointments-list-title">
        <h2 id="appointments-list-title" className="mb-4 font-semibold">Appointments</h2>
        <form onSubmit={applyFilters} className="mb-5 grid gap-3 md:grid-cols-5">
          <label className="text-sm text-slate-500">From<input aria-label="Appointments from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={`${inputClass} mt-1`} /></label>
          <label className="text-sm text-slate-500">To<input aria-label="Appointments to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={`${inputClass} mt-1`} /></label>
          <label className="text-sm text-slate-500">Employee
            <select aria-label="Filter by employee" value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)} className={`${inputClass} mt-1`}>
              <option value="">All employees</option>
              {employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
            </select>
          </label>
          <label className="text-sm text-slate-500">Status
            <select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={`${inputClass} mt-1`}>
              <option value="">All statuses</option>
              {business.config.statuses.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
          </label>
          <div className="flex items-end"><Button type="submit" size="sm" variant="secondary">Apply filters</Button></div>
        </form>
        {listLoading && <p className="text-sm text-slate-400">Loading appointments...</p>}
        {listError && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{listError}</div>}
        {listLoaded && !listError && appointments.length === 0 && <p className="text-sm text-slate-400">No appointments found</p>}
        {listLoaded && appointments.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-slate-500">
                <th className="py-2 pr-4 font-medium">When</th><th className="py-2 pr-4 font-medium">Contact</th><th className="py-2 pr-4 font-medium">Employee</th><th className="py-2 pr-4 font-medium">Service</th>
                {vehiclesEnabled && <th className="py-2 pr-4 font-medium">Vehicle</th>}
                <th className="py-2 pr-4 font-medium">Status</th><th className="py-2 font-medium">Actions</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {appointments.map((appointment) => (
                  <tr key={appointment.id}>
                    <td className="whitespace-nowrap py-3 pr-4">
                      <time dateTime={appointment.startsAt}>{new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(appointment.startsAt))}</time>
                      <span className="text-slate-400"> – {formatSlotLabel(appointment.endsAt, timeZone)}</span>
                    </td>
                    <td className="py-3 pr-4 font-medium">{contactName(appointment.contactId)}{appointment.note && <p className="max-w-xs truncate font-normal text-slate-500">{appointment.note}</p>}</td>
                    <td className="py-3 pr-4">{employeeName(appointment.employeeId)}</td>
                    <td className="py-3 pr-4">{serviceName(appointment.serviceId)}</td>
                    {vehiclesEnabled && <td className="py-3 pr-4">{vehicleName(appointment.vehicleId)}</td>}
                    <td className="py-3 pr-4">
                      <select aria-label={`Status for ${contactName(appointment.contactId)}`} value={appointment.status} disabled={busyId !== null} onChange={(e) => void changeStatus(appointment, e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm">
                        {!business.config.statuses.some((item) => item.key === appointment.status) && <option value={appointment.status}>{appointment.status}</option>}
                        {business.config.statuses.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                      </select>
                    </td>
                    <td className="py-3"><Button type="button" size="sm" variant="ghost" disabled={busyId !== null} aria-label={`Delete appointment for ${contactName(appointment.contactId)}`} onClick={() => void remove(appointment)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
