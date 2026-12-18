import { useEffect, useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../api";
import { validateConfig } from "../../config";
import TimezonePicker from "../TimezonePicker";
import type { Business, BusinessConfig, BusinessStatus, ClosedDate, DayHours, StatusKind, Weekday } from "../../types";

const WEEKDAYS: { key: Weekday; label: string }[] = [
  { key: "mon", label: "Monday" },
  { key: "tue", label: "Tuesday" },
  { key: "wed", label: "Wednesday" },
  { key: "thu", label: "Thursday" },
  { key: "fri", label: "Friday" },
  { key: "sat", label: "Saturday" },
  { key: "sun", label: "Sunday" },
];
const STATUS_KINDS: StatusKind[] = ["active", "completed", "cancelled"];
const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";

const TIMES: string[] = (() => {
  const out: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
    out.push(`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`);
  }
  return out;
})();

function timeSelect(id: string, label: string, value: string, onChange: (value: string) => void) {
  return (
    <>
      <label htmlFor={id} className="py-2 text-sm font-medium">{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputClass}>
        {TIMES.map((time) => <option key={time} value={time}>{time}</option>)}
      </select>
    </>
  );
}

function nowIn(timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, dateStyle: "medium", timeStyle: "short" }).format(new Date());
  } catch {
    return "—";
  }
}

function todayLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export default function ParamsTab({ business, onUpdated }: {
  business: Business;
  onUpdated: (business: Business) => void;
}) {
  const [config, setConfig] = useState<BusinessConfig>(business.config);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [appointmentsWarning, setAppointmentsWarning] = useState("");
  const [addingClosed, setAddingClosed] = useState(false);
  const [draftClosed, setDraftClosed] = useState<ClosedDate>({ dateFrom: "", dateTo: "", note: "" });
  const [showPast, setShowPast] = useState(false);

  useEffect(() => {
    setConfig(business.config);
    setError("");
    setSaved(false);
    setAppointmentsWarning("");
    setAddingClosed(false);
  }, [business.id]);

  function change(next: BusinessConfig) {
    setConfig(next);
    setSaved(false);
    setAppointmentsWarning("");
  }

  function setSchedule(patch: Partial<BusinessConfig["schedule"]>) {
    change({ ...config, schedule: { ...config.schedule, ...patch } });
  }

  function updateStatus(index: number, patch: Partial<BusinessStatus>) {
    change({
      ...config,
      statuses: config.statuses.map((status, i) => i === index ? { ...status, ...patch } : status),
    });
  }

  function toggleDayOff(day: Weekday) {
    const daysOff = config.schedule.daysOff.includes(day)
      ? config.schedule.daysOff.filter((d) => d !== day)
      : [...config.schedule.daysOff, day];
    setSchedule({ daysOff });
  }

  function setHours(patch: Partial<DayHours>) {
    setSchedule({ hours: { ...config.schedule.hours, ...patch } });
  }

  function setDayOverride(day: Weekday, patch: Partial<DayHours>) {
    const base = config.schedule.hours;
    const merged = { ...(config.schedule.dayOverrides[day] ?? base), ...patch };
    const dayOverrides = { ...config.schedule.dayOverrides };
    if (merged.openTime === base.openTime && merged.closeTime === base.closeTime
      && !merged.breakStart && !merged.breakEnd) {
      delete dayOverrides[day];
    } else {
      dayOverrides[day] = merged;
    }
    setSchedule({ dayOverrides });
  }

  function addClosedDate() {
    if (!draftClosed.dateFrom || !draftClosed.dateTo) return;
    setSchedule({ closedDates: [...config.schedule.closedDates, { ...draftClosed, note: draftClosed.note || undefined }] });
    setDraftClosed({ dateFrom: "", dateTo: "", note: "" });
    setAddingClosed(false);
  }

  function removeClosedDate(index: number) {
    setSchedule({ closedDates: config.schedule.closedDates.filter((_, i) => i !== index) });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const validationErrors = validateConfig(config);
    if (validationErrors.length > 0) {
      setError(validationErrors.map(({ field, message }) => `${field}: ${message}`).join(" · "));
      setSaved(false);
      return;
    }
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      if (!appointmentsWarning) {
        // Only dates added in this session are checked; pre-existing ones were confirmed before.
        const known = new Set(business.config.schedule.closedDates.map((d) => `${d.dateFrom}|${d.dateTo}`));
        const added = config.schedule.closedDates.filter((d) => !known.has(`${d.dateFrom}|${d.dateTo}`));
        let count = 0;
        for (const entry of added) {
          const result = await crmApi.listAppointments(business.id, { from: entry.dateFrom, to: entry.dateTo });
          count += result.appointments.length;
        }
        if (count > 0) {
          setAppointmentsWarning(`${count} appointments on these dates`);
          return;
        }
      }
      const result = await crmApi.updateConfig(business.id, config);
      setConfig(result.business.config);
      onUpdated(result.business);
      setSaved(true);
      setAppointmentsWarning("");
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  const schedule = config.schedule;
  const timezoneChanged = config.timezone !== business.config.timezone;
  const today = todayLocal();
  const closedWithIndex = schedule.closedDates
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => showPast || entry.dateTo >= today);

  return (
    <form onSubmit={save} className="space-y-6 rounded-xl border border-slate-200 bg-white p-5">
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {saved && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-700">Configuration saved</p>}
      {appointmentsWarning && (
        <div role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          {appointmentsWarning}
          <span className="mt-1 block text-xs">Press “Save configuration” again to save anyway.</span>
        </div>
      )}

      <section>
        <h2 className="mb-3 font-semibold">General</h2>
        <div className="max-w-md">
          <label htmlFor="business-timezone" className="mb-1 block text-sm font-medium">Timezone</label>
          <TimezonePicker value={config.timezone} onChange={(value) => change({ ...config, timezone: value })} />
          <p className="mt-1 text-xs text-slate-500">Current time: {nowIn(config.timezone)}</p>
          {timezoneChanged && (
            <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-800">
              Existing appointments keep their stored UTC times; changing the timezone shifts how they are displayed.
            </p>
          )}
        </div>
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Appointment statuses</h2>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => change({
              ...config,
              statuses: [...config.statuses, {
                key: `status_${Date.now()}`,
                label: "New status",
                kind: "active",
              }],
            })}
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> Add status
          </Button>
        </div>
        <div className="space-y-2">
          {config.statuses.map((status, index) => (
            <div key={status.key} className="grid gap-2 sm:grid-cols-[1fr_1fr_160px_40px]">
              <input aria-label="Status key" readOnly value={status.key} className={`${inputClass} bg-slate-50 text-slate-500`} />
              <input
                aria-label="Status label"
                required
                maxLength={50}
                value={status.label}
                onChange={(e) => updateStatus(index, { label: e.target.value })}
                className={inputClass}
              />
              <select
                aria-label="Status kind"
                value={status.kind}
                onChange={(e) => updateStatus(index, { kind: e.target.value as StatusKind })}
                className={inputClass}
              >
                {STATUS_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
              </select>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Remove ${status.label}`}
                onClick={() => change({ ...config, statuses: config.statuses.filter((_, i) => i !== index) })}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-3 font-semibold">Working hours</h2>
        <div className="mb-4">
          <p className="mb-2 text-sm font-medium">Days off</p>
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                aria-pressed={schedule.daysOff.includes(key)}
                onClick={() => toggleDayOff(key)}
                className={`rounded-full border px-3 py-1 text-sm ${
                  schedule.daysOff.includes(key)
                    ? "border-primary bg-primary text-white"
                    : "border-slate-200 bg-white text-slate-600"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid max-w-md gap-2 sm:grid-cols-[120px_1fr]">
          {timeSelect("hours-open", "Opening time", schedule.hours.openTime, (value) => setHours({ openTime: value }))}
          {timeSelect("hours-close", "Closing time", schedule.hours.closeTime, (value) => setHours({ closeTime: value }))}
        </div>

        <div className="mt-3 max-w-md">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={Boolean(schedule.hours.breakStart)}
              onChange={(e) => setHours(e.target.checked
                ? { breakStart: "13:00", breakEnd: "14:00" }
                : { breakStart: undefined, breakEnd: undefined })}
            />
            Break
          </label>
          {schedule.hours.breakStart && (
            <div className="mt-2 grid gap-2 sm:grid-cols-[120px_1fr]">
              {timeSelect("break-start", "Break start", schedule.hours.breakStart, (value) => setHours({ breakStart: value }))}
              {timeSelect("break-end", "Break end", schedule.hours.breakEnd ?? "", (value) => setHours({ breakEnd: value }))}
            </div>
          )}
        </div>

        <details className="mt-4 rounded-lg border border-slate-200 p-3">
          <summary className="cursor-pointer text-sm font-medium">Different hours for individual days</summary>
          <div className="mt-3 space-y-2">
            {WEEKDAYS
              .filter(({ key }) => !schedule.daysOff.includes(key))
              .map(({ key, label }) => {
                const hours = schedule.dayOverrides[key] ?? schedule.hours;
                return (
                  <div key={key} className="grid gap-2 sm:grid-cols-[120px_1fr_1fr]">
                    <p className="py-2 text-sm">{label}</p>
                    <select
                      aria-label={`${label} opening`}
                      value={hours.openTime}
                      onChange={(e) => setDayOverride(key, { openTime: e.target.value })}
                      className={inputClass}
                    >
                      {TIMES.map((time) => <option key={time} value={time}>{time}</option>)}
                    </select>
                    <select
                      aria-label={`${label} closing`}
                      value={hours.closeTime}
                      onChange={(e) => setDayOverride(key, { closeTime: e.target.value })}
                      className={inputClass}
                    >
                      {TIMES.map((time) => <option key={time} value={time}>{time}</option>)}
                    </select>
                  </div>
                );
              })}
          </div>
        </details>
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Closed dates</h2>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1 text-sm text-slate-500">
              <input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} />
              Show past
            </label>
            <Button type="button" size="sm" variant="secondary" onClick={() => setAddingClosed((v) => !v)}>
              {addingClosed ? "Cancel" : "+ Add"}
            </Button>
          </div>
        </div>

        {addingClosed && (
          <div className="mb-3 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <label className="text-sm">Closed from
              <input
                type="date"
                value={draftClosed.dateFrom}
                onChange={(e) => setDraftClosed({ ...draftClosed, dateFrom: e.target.value })}
                className={inputClass}
              />
            </label>
            <label className="text-sm">Closed to
              <input
                type="date"
                value={draftClosed.dateTo}
                onChange={(e) => setDraftClosed({ ...draftClosed, dateTo: e.target.value })}
                className={inputClass}
              />
            </label>
            <label className="text-sm">Note
              <input
                type="text"
                maxLength={100}
                value={draftClosed.note ?? ""}
                onChange={(e) => setDraftClosed({ ...draftClosed, note: e.target.value })}
                className={inputClass}
              />
            </label>
            <Button type="button" size="sm" onClick={addClosedDate}>Add</Button>
          </div>
        )}

        {closedWithIndex.length === 0 && <p className="text-sm text-slate-400">No closed dates</p>}
        <ul className="space-y-2">
          {closedWithIndex.map(({ entry, index }) => (
            <li key={`${entry.dateFrom}-${entry.dateTo}-${index}`} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <span>
                {entry.dateFrom} – {entry.dateTo}
                {entry.note ? <span className="text-slate-500"> · {entry.note}</span> : null}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Remove closed dates ${entry.dateFrom}`}
                onClick={() => removeClosedDate(index)}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <Button type="submit" loading={saving}>Save configuration</Button>
    </form>
  );
}
