import type { BusinessConfig } from "../core/types";
import { validateConfig, type ConfigValidationError } from "../core/config";
import { autoService } from "./auto-service";
import { beautySalon } from "./beauty-salon";
import type { TemplateUiDefinition } from "./types";

const templates: readonly TemplateUiDefinition[] = [beautySalon, autoService];

export function templateOptions(): { key: string; label: string }[] {
  return templates.map(({ key, label }) => ({ key, label }));
}

export function templateKeys(): string[] {
  return templates.map((template) => template.key);
}

export function getTemplateUi(key: string): TemplateUiDefinition | undefined {
  return templates.find((template) => template.key === key);
}

export function industryLabel(key: string): string {
  return getTemplateUi(key)?.label ?? key;
}

export function isTemplateKey(value: unknown): value is string {
  return typeof value === "string" && templates.some((template) => template.key === value);
}

export function validateConfigForIndustry(key: string, config: BusinessConfig): ConfigValidationError[] {
  const errors = validateConfig(config);
  const template = getTemplateUi(key);
  if (!template?.validateConfig) return errors;
  return [...errors, ...template.validateConfig(config as Record<string, unknown>)];
}
