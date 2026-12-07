import { useEffect, useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "../../../theme";
import { crmApi } from "../../api";
import { validateConfig } from "../../config";
import type { Business, BusinessConfig, BusinessStatus, DayRange, StatusKind, Weekday } from "../../types";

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

export default function ParamsTab({ business, onUpdated }: {
  business: Business;
  onUpdated: (business: Business) => void;
}) {
  const [config, setConfig] = useState<BusinessConfig>(business.config);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setConfig(business.config);
    setError("");
    setSaved(false);
  }, [business.id]);

  function change(next: BusinessConfig) {
    setConfig(next);
    setSaved(false);
  }

  function updateStatus(index: number, patch: Partial<BusinessStatus>) {
    change({
      ...config,
      statuses: config.statuses.map((status, i) => i === index ? { ...status, ...patch } : status),
    });
  }

  function updateRange(day: Weekday, index: number, patch: Partial<DayRange>) {
    change({
      ...config,
      workingHours: {
        ...config.workingHours,
        [day]: config.workingHours[day].map((range, i) => i === index ? { ...range, ...patch } : range),
      },
    });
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
      const result = await crmApi.updateConfig(business.id, config);
      setConfig(result.business.config);
      onUpdated(result.business);
      setSaved(true);
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-6 rounded-xl border border-slate-200 bg-white p-5">
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {saved && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-700">Configuration saved</p>}

      <section>
        <h2 className="mb-3 font-semibold">General</h2>
        <div className="max-w-md">
          <label htmlFor="business-timezone" className="mb-1 block text-sm font-medium">Timezone</label>
          <input
            id="business-timezone"
            required
            value={config.timezone}
            onChange={(e) => change({ ...config, timezone: e.target.value })}
            className={inputClass}
            placeholder="Europe/Kyiv"
          />
        </div>
        <label className="mt-4 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={config.modules.vehicles}
            onChange={(e) => change({ ...config, modules: { vehicles: e.target.checked } })}
            className="h-4 w-4 rounded border-slate-300"
          />
          Vehicles module
        </label>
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
        <div className="space-y-4">
          {WEEKDAYS.map(({ key: day, label }) => (
            <div key={day} className="grid gap-2 md:grid-cols-[120px_1fr]">
              <p className="py-2 text-sm font-medium">{label}</p>
              <div className="space-y-2">
                {config.workingHours[day].map((range, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <input
                      aria-label={`${label} start`}
                      type="time"
                      required
                      value={range.start}
                      onChange={(e) => updateRange(day, index, { start: e.target.value })}
                      className={inputClass}
                    />
                    <span className="text-slate-400">–</span>
                    <input
                      aria-label={`${label} end`}
                      type="time"
                      required
                      value={range.end}
                      onChange={(e) => updateRange(day, index, { end: e.target.value })}
                      className={inputClass}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${label} hours`}
                      onClick={() => change({
                        ...config,
                        workingHours: {
                          ...config.workingHours,
                          [day]: config.workingHours[day].filter((_, i) => i !== index),
                        },
                      })}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => change({
                    ...config,
                    workingHours: {
                      ...config.workingHours,
                      [day]: [...config.workingHours[day], { start: "09:00", end: "18:00" }],
                    },
                  })}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" /> Add hours
                </Button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <Button type="submit" loading={saving}>Save configuration</Button>
    </form>
  );
}
