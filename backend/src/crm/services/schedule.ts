import {
  WEEKDAYS,
  type BusinessConfig,
  type ClosedDate,
  type DayHours,
  type DayRange,
  type Weekday,
} from "../settings/business-config.js";

const DEFAULT_HOURS: DayHours = { openTime: "09:00", closeTime: "18:00" };

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * Closed dates are stored as individual days. Legacy per-range entries
 * ({dateFrom, dateTo}) are expanded into one entry per day so no old row is lost.
 */
function normalizeClosedDates(raw: unknown[]): ClosedDate[] {
  const out: ClosedDate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as { date?: unknown; dateFrom?: unknown; dateTo?: unknown; note?: unknown };
    const note = typeof entry.note === "string" && entry.note ? { note: entry.note } : {};
    if (typeof entry.date === "string") {
      out.push({ date: entry.date, ...note });
      continue;
    }
    if (typeof entry.dateFrom === "string" && typeof entry.dateTo === "string" && entry.dateFrom <= entry.dateTo) {
      // shortcut: legacy ranges expand up to 366 days; cap guards against a corrupt row
      for (let day = entry.dateFrom, count = 0; day <= entry.dateTo && count < 366; day = addDays(day, 1), count += 1) {
        out.push({ date: day, ...note });
      }
    }
  }
  return out;
}

/**
 * Runtime adapter for Business.config: legacy rows (per-day workingHours,
 * no schedule) are converted on read; rows already in the new shape pass
 * through untouched. The migration script writes the same result back.
 */
export function normalizeConfig(raw: Record<string, unknown>): BusinessConfig {
  const config = raw as unknown as BusinessConfig;
  if (config.schedule) {
    const closedDates = config.schedule.closedDates;
    const hasLegacyRange = Array.isArray(closedDates)
      && closedDates.some((entry) => !entry || typeof entry.date !== "string");
    if (!hasLegacyRange) return config;
    return { ...config, schedule: { ...config.schedule, closedDates: normalizeClosedDates(closedDates) } };
  }

  const legacy = raw.workingHours as Partial<Record<Weekday, { start: string; end: string }[]>> | undefined;
  const workingDays = WEEKDAYS.filter((day) => (legacy?.[day]?.length ?? 0) > 0);
  const firstRange = (day: Weekday) => legacy?.[day]?.[0];

  const hours: DayHours = workingDays.length
    ? { openTime: firstRange(workingDays[0])!.start, closeTime: firstRange(workingDays[0])!.end }
    : DEFAULT_HOURS;
  const dayOverrides: Partial<Record<Weekday, DayHours>> = {};
  for (const day of workingDays.slice(1)) {
    const range = firstRange(day)!;
    if (range.start !== hours.openTime || range.end !== hours.closeTime) {
      dayOverrides[day] = { openTime: range.start, closeTime: range.end };
    }
  }

  // Drop the legacy key so a migrated config no longer carries both shapes.
  const { workingHours: _dropped, ...rest } = raw;
  return {
    ...(rest as Omit<BusinessConfig, "schedule">),
    schedule: {
      daysOff: WEEKDAYS.filter((day) => !workingDays.includes(day)),
      hours,
      dayOverrides,
      closedDates: [],
    },
  };
}

/** Working intervals (wall-clock, business timezone) for one local date. */
export function getWorkingIntervals(config: BusinessConfig, date: string): DayRange[] {
  const { schedule } = config;
  const weekday = weekdayOf(date);
  if (schedule.daysOff.includes(weekday)) return [];
  if (schedule.closedDates.some((entry) => entry.date === date)) return [];

  const hours = schedule.dayOverrides[weekday] ?? schedule.hours;
  const { openTime, closeTime, breakStart, breakEnd } = hours;
  if (breakStart && breakEnd) {
    return [
      { start: openTime, end: breakStart },
      { start: breakEnd, end: closeTime },
    ];
  }
  return [{ start: openTime, end: closeTime }];
}

export function weekdayOf(date: string): Weekday {
  const names = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
  const [year, month, day] = date.split("-").map(Number);
  return names[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}
