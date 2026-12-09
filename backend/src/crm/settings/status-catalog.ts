import type { BusinessConfig, StatusKind } from "./business-config.js";

/** Allowed status kinds in a business config. */
export const STATUS_KINDS: StatusKind[] = ["active", "completed", "cancelled"];

/** Keys of the statuses that count as active (appointments in these states are live). */
export function ACTIVE_STATUS_KEYS(config: BusinessConfig): string[] {
  return config.statuses.filter((status) => status.kind === "active").map((status) => status.key);
}
