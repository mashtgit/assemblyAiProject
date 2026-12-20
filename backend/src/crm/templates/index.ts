// Template registry: the sole aggregation point for industry templates.
// It also keeps the Task 1 compatibility re-exports so existing core imports
// (`../templates/index.js`) keep working unchanged.
import { BEAUTY_SALON_TEMPLATE } from "./beauty-salon/index.js";
import { AUTO_SERVICE_TEMPLATE } from "./auto-service/index.js";
import type { TemplateDefinition } from "./types.js";
import { validateConfig, validateTemplateConfig, type ConfigError } from "../core/settings/validators.js";
import type { BusinessConfig } from "../core/settings/business-config.js";
import { ACTIVE_STATUS_KEYS } from "../core/settings/status-catalog.js";

export type {
  StatusKind,
  BusinessStatus,
  DayRange,
  Weekday,
  DayHours,
  Schedule,
  ClosedDate,
  BusinessConfig,
  IndustryKey,
  ModuleKey,
} from "../core/settings/business-config.js";
export { WEEKDAYS, CORE_MODULE_KEYS } from "../core/settings/business-config.js";
export { STATUS_KINDS, ACTIVE_STATUS_KEYS } from "../core/settings/status-catalog.js";
export { validateConfig, validateTemplateConfig, isValidTimezone, type ConfigError } from "../core/settings/validators.js";
export { parseName } from "../core/services/name.js";

/** @deprecated use ACTIVE_STATUS_KEYS */
export const activeStatusKeys = ACTIVE_STATUS_KEYS;

const TEMPLATES: readonly TemplateDefinition[] = [BEAUTY_SALON_TEMPLATE, AUTO_SERVICE_TEMPLATE];

export function listTemplates(): readonly TemplateDefinition[] {
  return TEMPLATES;
}

export function templateKeys(): string[] {
  return TEMPLATES.map((template) => template.key);
}

export function getTemplate(key: string): TemplateDefinition | undefined {
  return TEMPLATES.find((template) => template.key === key);
}

export function templateLabel(key: string): string {
  return getTemplate(key)?.label ?? key;
}

export function defaultTemplateConfig(key: string): Omit<BusinessConfig, "timezone"> & Record<string, unknown> {
  const template = getTemplate(key);
  return template ? template.defaultConfig() : ({} as Omit<BusinessConfig, "timezone"> & Record<string, unknown>);
}

export function templateConfig(key: string, timezone: string): BusinessConfig & Record<string, unknown> {
  return { ...defaultTemplateConfig(key), timezone };
}

export function allModuleKeys(): string[] {
  const keys: string[] = [];
  for (const template of TEMPLATES) {
    for (const key of template.modules) {
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

export function validateBusinessConfig(key: string, raw: unknown): ConfigError | null {
  const template = getTemplate(key);
  if (!template) return { error: "invalid industry", code: "invalid_industry", field: "industry" };
  const base = validateConfig(raw);
  if (base) return base;
  return template.validateConfig?.(raw as Record<string, unknown>) ?? null;
}

export function validateTemplateConfigForIndustry(key: string, raw: unknown): ConfigError | null {
  const template = getTemplate(key);
  if (!template) return { error: "invalid industry", code: "invalid_industry", field: "industryKey" };
  const base = validateTemplateConfig(raw);
  if (base) return base;
  return template.validateConfig?.(raw as Record<string, unknown>) ?? null;
}
