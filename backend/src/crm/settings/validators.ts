import { WEEKDAYS, type BusinessConfig, type Weekday } from "./business-config.js";
import { STATUS_KINDS } from "./status-catalog.js";
import { parseName } from "../services/name.js";

export type ConfigError = { error: string; code?: string; field?: string };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function validateConfigShape(raw: unknown, requireTimezone: boolean): ConfigError | null {
  if (!isPlainObject(raw)) {
    return { error: "config must be an object", field: "config" };
  }
  const config = raw as Partial<BusinessConfig>;
  if (requireTimezone && (typeof config.timezone !== "string" || !isValidTimezone(config.timezone))) {
    return { error: "invalid timezone", code: "invalid_timezone", field: "timezone" };
  }
  if (!Array.isArray(config.statuses) || config.statuses.length === 0) {
    return { error: "statuses must not be empty", code: "empty_statuses", field: "statuses" };
  }
  const keys = new Set<string>();
  for (const status of config.statuses) {
    if (!status || typeof status !== "object" || typeof status.key !== "string" || !/^[a-z][a-z0-9_]*$/.test(status.key)) {
      return { error: "invalid status key", field: "statuses" };
    }
    if (keys.has(status.key)) {
      return { error: "duplicate status key", code: "duplicate_status_key", field: "statuses" };
    }
    keys.add(status.key);
    if (typeof status.label !== "string" || status.label.length < 1 || status.label.length > 50) {
      return { error: "invalid status label", field: "statuses" };
    }
    if (!STATUS_KINDS.includes(status.kind)) {
      return { error: "invalid status kind", code: "invalid_status_kind", field: "statuses" };
    }
  }
  const schedule = (config as Partial<BusinessConfig>).schedule as unknown;
  if (!isPlainObject(schedule)) {
    return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
  }
  const { daysOff, hours, dayOverrides, closedDates } = schedule as Record<string, unknown>;
  if (!Array.isArray(daysOff) || daysOff.some((day) => !WEEKDAYS.includes(day as Weekday))) {
    return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
  }
  const badHours = validateDayHours(hours);
  if (badHours) return badHours;
  if (!isPlainObject(dayOverrides) || Object.entries(dayOverrides).some(
    ([day, value]) => !WEEKDAYS.includes(day as Weekday) || validateDayHours(value),
  )) {
    return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
  }
  if (!Array.isArray(closedDates)) {
    return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
  }
  for (const entry of closedDates) {
    const { date, note } = (entry ?? {}) as { date?: unknown; note?: unknown };
    if (!isLocalDate(date)) {
      return { error: "invalid closed dates", code: "invalid_closed_dates", field: "closedDates" };
    }
    if (note !== undefined && typeof note !== "string") {
      return { error: "invalid closed dates", code: "invalid_closed_dates", field: "closedDates" };
    }
  }
  const makes = (config as { makes?: unknown }).makes;
  if (makes !== undefined) {
    if (!Array.isArray(makes) || makes.some((make) =>
      typeof make !== "string" || make.trim().length < 1 || make.trim().length > 100)) {
      return { error: "invalid makes", code: "invalid_makes", field: "makes" };
    }
    const seen = new Set<string>();
    for (const make of makes) {
      const key = make.trim().toLowerCase();
      if (seen.has(key)) return { error: "duplicate make", code: "duplicate_make", field: "makes" };
      seen.add(key);
    }
  }
  return null;
}

/** null = valid; otherwise the shared schedule error. */
function validateDayHours(raw: unknown): ConfigError | null {
  const invalid = { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
  if (!isPlainObject(raw)) return invalid;
  const { openTime, closeTime, breakStart, breakEnd } = raw as Record<string, unknown>;
  if (typeof openTime !== "string" || typeof closeTime !== "string"
    || !HHMM.test(openTime) || !HHMM.test(closeTime) || closeTime <= openTime) {
    return invalid;
  }
  const hasBreakStart = breakStart !== undefined && breakStart !== null;
  const hasBreakEnd = breakEnd !== undefined && breakEnd !== null;
  if (hasBreakStart !== hasBreakEnd) return invalid;
  if (hasBreakStart) {
    if (typeof breakStart !== "string" || typeof breakEnd !== "string"
      || !HHMM.test(breakStart) || !HHMM.test(breakEnd)
      || !(breakStart > openTime) || !(breakEnd < closeTime) || !(breakEnd > breakStart)) {
      return invalid;
    }
  }
  return null;
}

export function isLocalDate(raw: unknown): raw is string {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [year, month, day] = raw.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function validateConfig(raw: unknown): ConfigError | null {
  return validateConfigShape(raw, true);
}

/** Template configs are stored without a timezone and must not carry the legacy modules mirror. */
export function validateTemplateConfig(raw: unknown): ConfigError | null {
  if (isPlainObject(raw) && "modules" in raw) {
    return {
      error: "template config must not carry a modules mirror",
      code: "legacy_modules",
      field: "modules",
    };
  }
  return validateConfigShape(raw, false);
}

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

