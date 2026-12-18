import type { BusinessConfig, DayHours, StatusKind, Weekday } from "./types";

export type ConfigValidationError = { field: string; message: string };

const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const STATUS_KINDS: StatusKind[] = ["active", "completed", "cancelled"];
const STATUS_KEY = /^[a-z][a-z0-9_]*$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

function validLocalDate(value: string): boolean {
  if (!LOCAL_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validateDayHours(hours: DayHours | undefined, errors: ConfigValidationError[]): void {
  const invalid = (message: string) => errors.push({ field: "workingHours", message });
  if (!hours || typeof hours.openTime !== "string" || typeof hours.closeTime !== "string") {
    invalid("Missing working hours");
    return;
  }
  if (!HHMM.test(hours.openTime) || !HHMM.test(hours.closeTime)) {
    invalid("Use HH:MM for working hours");
    return;
  }
  if (hours.closeTime <= hours.openTime) {
    invalid("Close must be after open");
    return;
  }
  const { breakStart, breakEnd } = hours;
  const hasBreak = breakStart !== undefined && breakStart !== null;
  const hasBreakEnd = breakEnd !== undefined && breakEnd !== null;
  if (hasBreak !== hasBreakEnd
    || (hasBreak && (!HHMM.test(breakStart!) || !HHMM.test(breakEnd!)
      || !(breakStart! > hours.openTime) || !(breakEnd! < hours.closeTime) || !(breakEnd! > breakStart!)))) {
    invalid("Break must be inside the working hours");
  }
}

export function validateConfig(config: BusinessConfig): ConfigValidationError[] {
  const errors: ConfigValidationError[] = [];
  if (!config.timezone || !validTimezone(config.timezone)) {
    errors.push({ field: "timezone", message: "Enter a valid IANA timezone" });
  }

  if (config.statuses.length === 0) {
    errors.push({ field: "statuses", message: "Add at least one appointment status" });
  }
  const keys = new Set<string>();
  for (const status of config.statuses) {
    if (!STATUS_KEY.test(status.key)) {
      errors.push({ field: "statuses", message: `Invalid status key: ${status.key}` });
    }
    if (keys.has(status.key)) {
      errors.push({ field: "statuses", message: `Duplicate status key: ${status.key}` });
    }
    keys.add(status.key);
    if (status.label.length < 1 || status.label.length > 50) {
      errors.push({ field: "statuses", message: `Status label for ${status.key} must be 1-50 characters` });
    }
    if (!STATUS_KINDS.includes(status.kind)) {
      errors.push({ field: "statuses", message: `Invalid kind for status ${status.key}` });
    }
  }

  const schedule = config.schedule;
  if (!schedule || typeof schedule !== "object") {
    errors.push({ field: "workingHours", message: "Missing schedule" });
    return errors;
  }

  if (!Array.isArray(schedule.daysOff)) {
    errors.push({ field: "workingHours", message: "Missing schedule" });
  } else {
    for (const day of schedule.daysOff) {
      if (!WEEKDAYS.includes(day)) {
        errors.push({ field: "workingHours", message: `Unknown weekday: ${day}` });
      }
    }
  }

  validateDayHours(schedule.hours, errors);

  if (schedule.dayOverrides && typeof schedule.dayOverrides === "object") {
    for (const [day, hours] of Object.entries(schedule.dayOverrides)) {
      if (!WEEKDAYS.includes(day as Weekday)) {
        errors.push({ field: "workingHours", message: `Unknown weekday: ${day}` });
      } else {
        validateDayHours(hours, errors);
      }
    }
  }

  if (!Array.isArray(schedule.closedDates)) {
    errors.push({ field: "closedDates", message: "Missing closed dates" });
  } else {
    for (const entry of schedule.closedDates) {
      if (!validLocalDate(entry.dateFrom) || !validLocalDate(entry.dateTo)) {
        errors.push({ field: "closedDates", message: "Use YYYY-MM-DD for closed dates" });
      } else if (entry.dateTo < entry.dateFrom) {
        errors.push({ field: "closedDates", message: "dateTo must be on or after dateFrom" });
      }
    }
  }

  return errors;
}
