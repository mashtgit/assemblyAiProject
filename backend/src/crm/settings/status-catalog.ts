import type { BusinessConfig, StatusKind } from "./business-config.js";

/** Allowed status kinds in a business config. */
export const STATUS_KINDS: StatusKind[] = ["active", "completed", "cancelled"];

/** Keys of the statuses that count as active (appointments in these states are live). */
export function ACTIVE_STATUS_KEYS(config: BusinessConfig): string[] {
  return config.statuses.filter((status) => status.kind === "active").map((status) => status.key);
}

/** A catalog row for the `AppointmentStatus` table. */
export type StatusCatalogRow = {
  key: string;
  label: string;
  kind: StatusKind;
  isFinal: boolean;
  sortOrder: number;
};

/** Config statuses as `AppointmentStatus` rows (active statuses are not final). */
export function statusCatalogRows(config: BusinessConfig): StatusCatalogRow[] {
  return config.statuses.map((status, sortOrder) => ({
    key: status.key,
    label: status.label,
    kind: status.kind,
    isFinal: status.kind !== "active",
    sortOrder,
  }));
}
