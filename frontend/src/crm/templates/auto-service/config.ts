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
