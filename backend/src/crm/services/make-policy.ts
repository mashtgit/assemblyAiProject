import type { BusinessConfig } from "../settings/business-config.js";

function makeKey(make: string): string {
  return make.trim().toLowerCase();
}

/** `makes` absent = no make restriction (e.g. beauty_salon); present = whitelist. */
export function isMakeServiceable(
  config: Pick<BusinessConfig, "makes"> | null | undefined,
  make: string | null | undefined,
): boolean {
  const makes = config?.makes;
  if (makes === undefined) return true;
  if (!make) return false;
  const key = makeKey(make);
  return makes.some((item) => makeKey(item) === key);
}
