import type { BusinessConfig } from "../../core/settings/business-config.js";
import type { ConfigError } from "../../core/settings/validators.js";

export type AutoServiceConfig = BusinessConfig & { makes: string[]; fuelTypes: string[] };

/** `makes` present as a string array; any other shape reads as absent. */
export function readMakes(config: unknown): string[] | undefined {
  if (!config || typeof config !== "object" || Array.isArray(config)) return undefined;
  const makes = (config as { makes?: unknown }).makes;
  if (!Array.isArray(makes)) return undefined;
  return makes.filter((make): make is string => typeof make === "string");
}

/** `makes` absent = no make restriction; present = whitelist. */
export function isMakeServiceable(config: unknown, make: string | null | undefined): boolean {
  const makes = readMakes(config);
  if (makes === undefined) return true;
  if (!make) return false;
  const key = make.trim().toLowerCase();
  return makes.some((item) => item.trim().toLowerCase() === key);
}

/** `fuelTypes` present as a string array; any other shape reads as absent. */
export function readFuelTypes(config: unknown): string[] | undefined {
  if (!config || typeof config !== "object" || Array.isArray(config)) return undefined;
  const fuelTypes = (config as { fuelTypes?: unknown }).fuelTypes;
  if (!Array.isArray(fuelTypes)) return undefined;
  return fuelTypes.filter((fuel): fuel is string => typeof fuel === "string");
}

/** `fuelTypes` absent = no fuel restriction; present = whitelist. */
export function isFuelServiceable(config: unknown, fuel: string | null | undefined): boolean {
  const fuelTypes = readFuelTypes(config);
  if (fuelTypes === undefined) return true;
  if (!fuel) return false;
  const key = fuel.trim().toLowerCase();
  return fuelTypes.some((item) => item.trim().toLowerCase() === key);
}

/** Verbatim old makes rules: `invalid_makes` / `duplicate_make`, field `makes`. */
export function validateAutoServiceConfig(raw: Record<string, unknown>): ConfigError | null {
  const makes = raw.makes;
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
  const fuelTypes = raw.fuelTypes;
  if (fuelTypes !== undefined) {
    if (!Array.isArray(fuelTypes) || fuelTypes.some((fuel) =>
      typeof fuel !== "string" || fuel.trim().length < 1 || fuel.trim().length > 100)) {
      return { error: "invalid fuel types", code: "invalid_fuel_types", field: "fuelTypes" };
    }
    const seen = new Set<string>();
    for (const fuel of fuelTypes) {
      const key = fuel.trim().toLowerCase();
      if (seen.has(key)) return { error: "duplicate fuel type", code: "duplicate_fuel_type", field: "fuelTypes" };
      seen.add(key);
    }
  }
  return null;
}
