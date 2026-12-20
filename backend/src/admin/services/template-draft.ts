import type { Prisma } from "@prisma/client";
import { DEFAULT_PLAN_KEY } from "../../crm/core/services/policy.js";
import type { ConfigError } from "../../crm/core/settings/validators.js";

export type TemplateModuleInput = { moduleKey: string; enabled: boolean };

type ModuleFacts = {
  /** moduleKey -> sortOrder, from the module registry. */
  known: Map<string, number>;
  compatible: Set<string>;
  entitled: Set<string>;
};

async function loadFacts(
  tx: Prisma.TransactionClient,
  industryKey: string,
): Promise<ModuleFacts> {
  const [modules, compatible, entitled] = await Promise.all([
    tx.crmModule.findMany({ select: { key: true, sortOrder: true } }),
    tx.industryModule.findMany({ where: { industryKey }, select: { moduleKey: true } }),
    tx.planModule.findMany({ where: { planKey: DEFAULT_PLAN_KEY }, select: { moduleKey: true } }),
  ]);
  return {
    known: new Map(modules.map((m) => [m.key, m.sortOrder])),
    compatible: new Set(compatible.map((m) => m.moduleKey)),
    entitled: new Set(entitled.map((m) => m.moduleKey)),
  };
}

/** Default module set for a new template version: industry x default plan, in registry order. */
export async function deriveTemplateModules(
  tx: Prisma.TransactionClient,
  industryKey: string,
): Promise<TemplateModuleInput[]> {
  const facts = await loadFacts(tx, industryKey);
  return [...facts.known.entries()]
    .filter(([key]) => facts.compatible.has(key) && facts.entitled.has(key))
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .map(([moduleKey]) => ({ moduleKey, enabled: true }));
}

/**
 * Rejects a module set that would make a published version unusable:
 * unknown, industry-incompatible, plan-unentitled, duplicated or empty.
 */
export async function validateTemplateModules(
  tx: Prisma.TransactionClient,
  industryKey: string,
  raw: unknown,
): Promise<ConfigError | null> {
  if (!Array.isArray(raw)) {
    return { error: "modules must be an array", code: "invalid_template_modules", field: "modules" };
  }
  if (raw.length === 0) {
    return { error: "template must not have an empty module set", code: "empty_template_modules", field: "modules" };
  }
  if (raw.length > 100) {
    return { error: "modules array too large", code: "modules_too_large", field: "modules" };
  }

  const seen = new Set<string>();
  for (const row of raw) {
    const key = (row as { moduleKey?: unknown } | null)?.moduleKey;
    if (typeof key !== "string" || key.length === 0) {
      return { error: "invalid module key", code: "unknown_module", field: "modules" };
    }
    if (typeof (row as { enabled?: unknown }).enabled !== "boolean") {
      return { error: "module enabled must be a boolean", code: "invalid_template_module", field: "modules" };
    }
    if (seen.has(key)) {
      return { error: `duplicate template module: ${key}`, code: "duplicate_template_module", field: key };
    }
    seen.add(key);
  }

  const facts = await loadFacts(tx, industryKey);
  for (const row of raw) {
    const key = (row as { moduleKey: string }).moduleKey;
    if (!facts.known.has(key)) {
      return { error: `unknown module: ${key}`, code: "unknown_module", field: key };
    }
    if (!facts.compatible.has(key)) {
      return { error: `module not compatible with industry: ${key}`, code: "module_incompatible", field: key };
    }
    if (!facts.entitled.has(key)) {
      return { error: `module not entitled by plan: ${key}`, code: "module_not_entitled", field: key };
    }
  }

  if (!raw.some((row) => (row as { enabled?: unknown }).enabled === true)) {
    return { error: "template must enable at least one module", code: "no_enabled_template_module", field: "modules" };
  }
  return null;
}
