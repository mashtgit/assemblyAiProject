import { useEffect, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "../../../../theme";
import { crmApi } from "../../api";
import { monthDays, shiftMonth, weekdayOf } from "../../calendar";
import { eligibleEmployees } from "../../employee-filter";
import { dayKey, formatSlotLabel, zonedDateTimeToIso } from "../../time";
import type { Appointment, Business, Contact, Employee, Service, Slot, Vehicle } from "../../types";

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
type AppointmentFilters = { from?: string; to?: string; employeeId?: string; status?: string };

const ERROR_TEXT: Record<string, string> = {
  slot_taken: "This time slot is already taken. Choose another free slot.",
  closed_date: "The business is closed on this date.",
  day_off: "The business is closed on this day of the week.",
  outside_working_hours: "This time is outside working hours.",
  employee_not_eligible: "This employee does not provide the selected service.",
  status_transition_not_allowed: "This appointment cannot change to that status anymore.",
  status_not_started: "The appointment has not started yet — it can be marked Done only after it starts.",
};

function errorText(error: unknown): string {
  const e = error as Error & { code?: string };
  return (e.code && ERROR_TEXT[e.code]) || String(e?.message ?? error);
}

export default function AppointmentsTab({ business }: { business: Business }) {
  const isAuto = business.industry === "auto_service";
  const timeZone = business.config.timezone;
  const schedule = business.config.schedule;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const today = dayKey(new Date(nowMs).toISOString(), timeZone);

  // Re-evaluate the clock every 30s so expired slots disappear without a refetch.
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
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
  const [creatingVehicle, setCreatingVehicle] = useState(false);
  const [newVehicleMake, setNewVehicleMake] = useState("");
  const [newVehicleModel, setNewVehicleModel] = useState("");
  const [newVehiclePlate, setNewVehiclePlate] = useState("");
  const [vehicleCreating, setVehicleCreating] = useState(false);
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsLoaded, setSlotsLoaded] = useState(false);
  const [slotsError, setSlotsError] = useState("");
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const [slotRefresh, setSlotRefresh] = useState(0);
  const [moving, setMoving] = useState<Appointment | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedSlot && new Date(selectedSlot.startsAt).getTime() <= nowMs) setSelectedSlot(null);
  }, [nowMs, selectedSlot]);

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
    let active = true;
    setSelectedSlot(null);
    setSlots([]);
    setSlotsLoading(true);
    setSlotsLoaded(false);
    setSlotsError("");
    crmApi.listSlots(business.id, day, employeeId || undefined, serviceId || undefined)
      .then((result) => {
        if (!active) return;
        setSlots(result.slots);
        setSlotsLoaded(true);
      })
      .catch((e) => { if (active) setSlotsError(String((e as Error).message)); })
      .finally(() => { if (active) setSlotsLoading(false); });
    return () => { active = false; };
  }, [business.id, day, employeeId, serviceId, slotRefresh]);

  function resetForm() {
    setContactId("");
    setEmployeeId("");
    setServiceId("");
    setVehicleId("");
    setSelectedSlot(null);
    setMoving(null);
    setFormError("");
    cancelNewVehicle();
  }

  function cancelNewVehicle() {
    setCreatingVehicle(false);
    setNewVehicleMake("");
    setNewVehicleModel("");
    setNewVehiclePlate("");
  }

  async function createNewVehicle() {
    if (!contactId) return;
    setVehicleCreating(true);
    setFormError("");
    try {
      const result = await crmApi.createVehicle(business.id, {
        contactId,
        make: newVehicleMake.trim(),
        model: newVehicleModel.trim(),
        plate: newVehiclePlate.trim() || null,
      });
      const vehicle = result.vehicle;
      setVehicles((current) => [...current, vehicle]);
      setVehicleId(vehicle.id);
      cancelNewVehicle();
    } catch (e) {
      setFormError(String((e as Error).message));
    } finally {
      setVehicleCreating(false);
    }
  }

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

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!selectedSlot) {
      setFormError("Pick a free time slot");
      return;
    }
    if (isAuto && !moving) {
      if (!vehicleId) {
        setFormError("Select a vehicle");
        return;
      }
      if (!serviceId) {
        setFormError("Select a service");
        return;
      }
    }
    setSaving(true);
    setFormError("");
    try {
      if (moving) {
        await crmApi.updateAppointment(business.id, moving.id, { startsAt: selectedSlot.startsAt });
      } else {
        await crmApi.createAppointment(business.id, {
          contactId,
          employeeId: employeeId || null,
          serviceId: serviceId || null,
          vehicleId: vehiclesEnabled ? vehicleId || null : null,
          status: initialStatus,
          startsAt: selectedSlot.startsAt,
        });
      }
      resetForm();
      setFilters((current) => ({ ...current }));
      setSlotRefresh((value) => value + 1);
    } catch (e) {
      const error = e as Error & { code?: string; httpStatus?: number };
      setFormError(errorText(error));
      if (error.httpStatus === 409 && error.code === "slot_taken") {
        setSlotRefresh((value) => value + 1);
      }
    } finally {
      setSaving(false);
    }
  }

  function startMove(appointment: Appointment) {
    setMoving(appointment);
    setContactId(appointment.contactId);
    setEmployeeId(appointment.employeeId ?? "");
    setServiceId(appointment.serviceId ?? "");
    setVehicleId(appointment.vehicleId ?? "");
    const appointmentDay = dayKey(appointment.startsAt, timeZone);
    setDay(appointmentDay);
    setMonth(appointmentDay.slice(0, 7));
    setSelectedSlot(null);
    setFormError("");
    document.getElementById("new-appointment-title")?.scrollIntoView?.({ behavior: "smooth" });
  }

  function statusKind(key: string): string | undefined {
    return business.config.statuses.find((item) => item.key === key)?.kind;
  }

  async function changeStatus(appointment: Appointment, nextStatus: string) {
    if (nextStatus === appointment.status) return;
    const target = business.config.statuses.find((item) => item.key === nextStatus);
    if (target && target.kind !== "active") {
      const upcoming = new Date(appointment.startsAt).getTime() > Date.now();
      const message = target.kind === "cancelled" && upcoming
        ? `Mark as "${target.label}"? The time slot will be freed. You can reopen it until the appointment starts.`
        : `Mark as "${target.label}"? This is final and cannot be undone.`;
      if (!confirm(message)) return;
    }
    setBusyId(appointment.id);
    setListError("");
    try {
      const result = await crmApi.updateAppointment(business.id, appointment.id, { status: nextStatus });
      setAppointments((current) => filters.status && nextStatus !== filters.status
        ? current.filter((item) => item.id !== appointment.id)
        : current.map((item) => item.id === appointment.id ? result.appointment : item));
    } catch (e) {
      setListError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function reopen(appointment: Appointment) {
    setBusyId(appointment.id);
    setListError("");
    try {
      const result = await crmApi.updateAppointment(business.id, appointment.id, { status: initialStatus });
      setAppointments((current) => current.map((item) => item.id === appointment.id ? result.appointment : item));
    } catch (e) {
      setListError(errorText(e));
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
  const makeServiced = (make: string) => {
    const makes = business.config.makes;
    if (!makes) return true;
    return makes.some((item) => item.trim().toLowerCase() === make.trim().toLowerCase());
  };
  const contactVehicles = vehicles.filter(
    (vehicle) => vehicle.contactId === contactId && (!isAuto || makeServiced(vehicle.make)),
  );
  const slotDuration = selectedSlot
    ? Math.round((new Date(selectedSlot.endsAt).getTime() - new Date(selectedSlot.startsAt).getTime()) / 60_000)
    : 0;
  const movingLocked = Boolean(moving);
  const visibleSlots = slots.filter((slot) => new Date(slot.startsAt).getTime() > nowMs);

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="new-appointment-title">
        <h2 id="new-appointment-title" className="mb-4 font-semibold">
          {moving ? "Reschedule appointment" : "New appointment"}
        </h2>
        {referenceLoading && <p className="mb-3 text-sm text-slate-400">Loading contacts and staff...</p>}
        {referenceError && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{referenceError}</div>}
        {formError && <div role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{formError}</div>}
        <form onSubmit={submit} className="grid gap-4 md:grid-cols-2">
          <label className="text-sm font-medium">Contact
            <select disabled={movingLocked} required value={contactId} onChange={(e) => { setContactId(e.target.value); setVehicleId(""); }} className={`${inputClass} mt-1`}>
              <option value="">Select contact</option>
              {contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name} · {contact.phone}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Employee
            <select disabled={movingLocked} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className={`${inputClass} mt-1`}>
              <option value="">Unassigned</option>
              {eligibleEmployees(employees, serviceId).map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Service
            <select
              disabled={movingLocked}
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
              {!isAuto && <option value="">No service (30 min)</option>}
              {services.map((service) => <option key={service.id} value={service.id}>{service.name} · {service.durationMinutes} min</option>)}
            </select>
          </label>
          {vehiclesEnabled && (
            <div className="flex items-end gap-2">
              <label className="text-sm font-medium shrink-0">Vehicle
                <select disabled={movingLocked} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} className={`${inputClass} mt-1`}>
                  {!isAuto && <option value="">No vehicle</option>}
                  {contactVehicles.map((vehicle) => (
                    <option key={vehicle.id} value={vehicle.id}>{vehicle.make} {vehicle.model}{vehicle.plate ? ` · ${vehicle.plate}` : ""}</option>
                  ))}
                </select>
              </label>
              {!creatingVehicle && contactId && (
                <Button type="button" size="sm" onClick={() => setCreatingVehicle(true)} disabled={vehicleCreating}>Add vehicle</Button>
              )}
            </div>
          )}
          {creatingVehicle && contactId && (
            <div className="md:col-span-2 rounded-lg border border-slate-200 bg-white p-3 mt-2">
              <p className="mb-2 text-sm font-medium">New vehicle for {contacts.find((c) => c.id === contactId)?.name}</p>
              <div className="grid gap-2 md:grid-cols-3">
                <label className="text-sm font-medium">Make
                  <input required value={newVehicleMake} onChange={(e) => setNewVehicleMake(e.target.value)} className={inputClass} placeholder="Make" />
                </label>
                <label className="text-sm font-medium">Model
                  <input required value={newVehicleModel} onChange={(e) => setNewVehicleModel(e.target.value)} className={inputClass} placeholder="Model" />
                </label>
                <label className="text-sm font-medium">Plate
                  <input value={newVehiclePlate} onChange={(e) => setNewVehiclePlate(e.target.value)} className={inputClass} placeholder="Plate (optional)" />
                </label>
              </div>
              <div className="flex gap-2 mt-2">
                <Button type="button" size="sm" variant="secondary" onClick={cancelNewVehicle} disabled={vehicleCreating}>Cancel</Button>
                <Button type="button" size="sm" onClick={createNewVehicle} disabled={vehicleCreating || !newVehicleMake || !newVehicleModel}>Create</Button>
              </div>
            </div>
          )}

          <div className="md:col-span-2" role="group" aria-label="Appointment calendar">
            <p className="mb-2 text-sm font-medium">Date <span className="font-normal text-slate-400">(Times shown in {timeZone})</span></p>
            <div className="max-w-md rounded-lg border border-slate-200 p-3">
              <div className="mb-2 flex items-center justify-between">
                <Button type="button" size="sm" variant="ghost" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>‹</Button>
                <p className="text-sm font-medium">{month}</p>
                <Button type="button" size="sm" variant="ghost" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>›</Button>
              </div>
              <div className="grid grid-cols-7 gap-1 text-center">
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label) => (
                  <span key={label} className="text-xs text-slate-400">{label}</span>
                ))}
                {monthDays(month).map((date, index) => {
                  if (!date) return <span key={`empty-${index}`} />;
                  const closedEntry = schedule.closedDates.find((entry) => entry.date === date);
                  const dayOff = schedule.daysOff.includes(weekdayOf(date));
                  const past = date < today;
                  const disabled = Boolean(closedEntry) || past || dayOff;
                  const title = closedEntry ? (closedEntry.note || "Closed") : past ? "Past day" : dayOff ? "Day off" : undefined;
                  return (
                    <button
                      key={date}
                      type="button"
                      aria-label={date}
                      aria-pressed={day === date}
                      disabled={disabled}
                      title={title}
                      onClick={() => setDay(date)}
                      className={`rounded-md py-1 text-sm ${
                        day === date
                          ? "bg-primary text-white"
                          : disabled
                            ? "text-slate-300"
                            : "text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {Number(date.slice(-2))}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="md:col-span-2">
            <p className="text-sm font-medium">Time</p>
            {!employeeId && (
              <p className="mt-1 text-xs text-amber-700">No employee selected — conflicts are not checked.</p>
            )}
            {slotsLoading && <p className="mt-1 text-sm text-slate-400">Loading free slots...</p>}
            {slotsError && <p className="mt-1 text-sm text-red-700">{slotsError}</p>}
            {slotsLoaded && !slotsError && visibleSlots.length === 0 && <p className="mt-1 text-sm text-slate-400">No free slots on this day</p>}
            {slotsLoaded && visibleSlots.length > 0 && (
              <div role="group" aria-label="Time slots" className="mt-2 flex flex-wrap gap-2">
                {visibleSlots.map((slot) => {
                  const label = `${formatSlotLabel(slot.startsAt, timeZone)}–${formatSlotLabel(slot.endsAt, timeZone)}`;
                  const active = selectedSlot?.startsAt === slot.startsAt;
                  return (
                    <button
                      key={slot.startsAt}
                      type="button"
                      aria-pressed={active}
                      onClick={() => { setSelectedSlot(slot); setFormError(""); }}
                      className={`rounded-lg border px-3 py-1.5 text-sm ${
                        active ? "border-primary bg-primary text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
            {selectedSlot && (
              <p className="mt-2 text-sm text-slate-600">
                Selected: {formatSlotLabel(selectedSlot.startsAt, timeZone)}–{formatSlotLabel(selectedSlot.endsAt, timeZone)} ({slotDuration} min)
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 md:col-span-2">
            <Button type="submit" size="sm" loading={saving} disabled={!referenceLoaded || !contactId || !selectedSlot || (isAuto && !moving && (!vehicleId || !serviceId))}>
              {moving ? "Move appointment" : "Create appointment"}
            </Button>
            {moving && (
              <Button type="button" size="sm" variant="secondary" onClick={resetForm}>Cancel reschedule</Button>
            )}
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
                        {business.config.statuses.map((item) => {
                          // The visit outcome cannot be recorded before the appointment starts.
                          const notStarted = item.kind === "completed"
                            && new Date(appointment.startsAt).getTime() > nowMs;
                          return (
                            <option
                              key={item.key}
                              value={item.key}
                              disabled={notStarted}
                              title={notStarted ? "Available after the appointment starts" : undefined}
                            >
                              {item.label}
                            </option>
                          );
                        })}
                      </select>
                      {statusKind(appointment.status) === "active" && new Date(appointment.endsAt).getTime() <= nowMs && (
                        <span className="mt-1 block text-xs text-amber-700">Awaiting outcome</span>
                      )}
                    </td>
                    <td className="flex gap-1 py-3">
                      {statusKind(appointment.status) === "cancelled" && new Date(appointment.startsAt).getTime() > nowMs && (
                        <Button type="button" size="sm" variant="secondary" disabled={busyId !== null} aria-label={`Reopen appointment for ${contactName(appointment.contactId)}`} onClick={() => void reopen(appointment)}>Reopen</Button>
                      )}
                      <Button type="button" size="sm" variant="secondary" disabled={busyId !== null} aria-label={`Move appointment for ${contactName(appointment.contactId)}`} onClick={() => startMove(appointment)}>Move</Button>
                      <Button type="button" size="sm" variant="ghost" disabled={busyId !== null} aria-label={`Delete appointment for ${contactName(appointment.contactId)}`} onClick={() => void remove(appointment)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                    </td>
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
