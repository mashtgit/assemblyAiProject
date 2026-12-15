// Compatibility shim: the CRM settings modules own the source of truth.
// Existing imports (`../templates/index.js`) keep working unchanged.
export type {
  StatusKind,
  BusinessStatus,
  DayRange,
  Weekday,
  BusinessConfig,
  IndustryKey,
} from "../settings/business-config.js";
export { WEEKDAYS } from "../settings/business-config.js";
export { INDUSTRIES, INDUSTRY_TEMPLATES, templateConfig } from "../settings/industry-templates.js";
export { STATUS_KINDS, ACTIVE_STATUS_KEYS } from "../settings/status-catalog.js";
export { validateConfig, isValidTimezone, type ConfigError } from "../settings/validators.js";
export { parseName } from "../services/name.js";

import { ACTIVE_STATUS_KEYS } from "../settings/status-catalog.js";

/** @deprecated use ACTIVE_STATUS_KEYS */
export const activeStatusKeys = ACTIVE_STATUS_KEYS;
