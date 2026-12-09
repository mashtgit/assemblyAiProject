import { WEEKDAYS, type BusinessConfig } from "./business-config.js";
import { STATUS_KINDS } from "./status-catalog.js";

export type ConfigError = { error: string; code?: string; field?: string };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateConfig(raw: unknown): ConfigError | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "config must be an object", field: "config" };
  }
  const config = raw as Partial<BusinessConfig>;
  if (typeof config.timezone !== "string" || !isValidTimezone(config.timezone)) {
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
  const hours = config.workingHours as unknown;
  if (!hours || typeof hours !== "object") {
    return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
  }
  for (const day of WEEKDAYS) {
    const ranges = (hours as Record<string, unknown>)[day];
    if (!Array.isArray(ranges)) {
      return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
    }
    for (const range of ranges) {
      const { start, end } = (range ?? {}) as { start?: unknown; end?: unknown };
      if (typeof start !== "string" || typeof end !== "string" || !HHMM.test(start) || !HHMM.test(end) || end <= start) {
        return { error: "invalid working hours", code: "invalid_working_hours", field: "workingHours" };
      }
    }
  }
  if (!config.modules || typeof config.modules.vehicles !== "boolean") {
    return { error: "modules.vehicles must be a boolean", field: "modules" };
  }
  return null;
}

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function parseName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  return name.length >= 1 && name.length <= 100 ? name : null;
}
