import type { BusinessConfig, StatusKind, Weekday } from "./types";

export type ConfigValidationError = { field: string; message: string };

const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const STATUS_KINDS: StatusKind[] = ["active", "completed", "cancelled"];
const STATUS_KEY = /^[a-z][a-z0-9_]*$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function validTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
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

  for (const day of WEEKDAYS) {
    const ranges = config.workingHours?.[day];
    if (!Array.isArray(ranges)) {
      errors.push({ field: "workingHours", message: `Missing working hours for ${day}` });
      continue;
    }
    for (const range of ranges) {
      if (!HHMM.test(range.start) || !HHMM.test(range.end)) {
        errors.push({ field: "workingHours", message: `Use HH:MM for ${day} working hours` });
      } else if (range.end <= range.start) {
        errors.push({ field: "workingHours", message: `End must be after start for ${day}` });
      }
    }
  }

  if (typeof config.modules?.vehicles !== "boolean") {
    errors.push({ field: "modules", message: "Vehicles module must be a boolean" });
  }
  return errors;
}
