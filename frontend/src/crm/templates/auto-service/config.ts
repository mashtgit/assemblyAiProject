import type { ConfigValidationError } from "../../core/config";

/** `makes` present as a string array; any other shape reads as absent. */
export function readMakes(config: unknown): string[] | undefined {
  if (!config || typeof config !== "object" || Array.isArray(config)) return undefined;
  const makes = (config as { makes?: unknown }).makes;
  if (!Array.isArray(makes)) return undefined;
  return makes.filter((make): make is string => typeof make === "string");
}

/** `makes` absent = no make restriction; present = case-insensitive trimmed whitelist. */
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

/** Same fuel types rules as the backend: invalid shape or a case-insensitive duplicate. */
export function validateFuelTypes(config: Record<string, unknown>): ConfigValidationError[] {
  const fuelTypes = config.fuelTypes;
  if (fuelTypes === undefined) return [];
  if (!Array.isArray(fuelTypes) || fuelTypes.some((fuel) =>
    typeof fuel !== "string" || fuel.trim().length < 1 || fuel.trim().length > 100)) {
    return [{ field: "fuelTypes", message: "Fuel types must be 1-100 characters" }];
  }
  const seen = new Set<string>();
  for (const fuel of fuelTypes) {
    const key = fuel.trim().toLowerCase();
    if (seen.has(key)) return [{ field: "fuelTypes", message: `Duplicate fuel type: ${fuel}` }];
    seen.add(key);
  }
  return [];
}

/** Same makes rules as the backend: invalid shape or a case-insensitive duplicate. */
export function validateMakes(config: Record<string, unknown>): ConfigValidationError[] {
  const makes = config.makes;
  if (makes === undefined) return [];
  if (!Array.isArray(makes) || makes.some((make) =>
    typeof make !== "string" || make.trim().length < 1 || make.trim().length > 100)) {
    return [{ field: "makes", message: "Makes must be 1-100 characters" }];
  }
  const seen = new Set<string>();
  for (const make of makes) {
    const key = make.trim().toLowerCase();
    if (seen.has(key)) return [{ field: "makes", message: `Duplicate make: ${make}` }];
    seen.add(key);
  }
  return [];
}
