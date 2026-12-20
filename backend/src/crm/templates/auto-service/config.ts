import type { BusinessConfig } from "../../core/settings/business-config.js";
import type { ConfigError } from "../../core/settings/validators.js";

/** Default car makes an auto_service business can service; owner edits them per business. */
export const AUTO_SERVICE_MAKES: readonly string[] = [
  "Toyota",
  "Volkswagen",
  "Ford",
  "Nissan",
  "BMW",
  "Mercedes-Benz",
  "Audi",
  "Chevrolet",
  "Mazda",
  "Subaru",
  "Suzuki",
  "Mitsubishi",
  "Jeep",
  "Chinese Brands",
  "Lexus",
  "Honda",
  "Tesla",
  "Alfa Romeo",
  "Hyundai",
  "Kia",
  "Infiniti",
  "Acura",
  "Land Rover",
  "Porsche",
  "Opel",
  "Peugeot",
  "Renault",
  "Fiat",
  "Volvo",
  "Skoda",
  "Citroen",
  "MINI",
];

export type AutoServiceConfig = BusinessConfig & { makes: string[] };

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
  return null;
}
