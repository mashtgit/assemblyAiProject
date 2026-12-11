import type { BusinessContext } from "./tenant-scope.js";

export type Actor = { kind: "user" | "agent"; id: string };
export type ModuleKey =
  | "contacts"
  | "staff"
  | "services"
  | "appointments"
  | "journal"
  | "vehicles"
  | "treatments"
  | "repair_orders";
export type ModuleAction = "read" | "write";

export type PermissionProvider = (
  actor: Actor,
  ctx: BusinessContext,
  moduleKey: ModuleKey,
  action: ModuleAction,
) => Promise<boolean>;

/** Every module with endpoints today; all are seeded into the registry. */
export const MODULE_KEYS = [
  "contacts",
  "staff",
  "services",
  "appointments",
  "journal",
  "vehicles",
  "treatments",
  "repair_orders",
] as const satisfies readonly ModuleKey[];

/**
 * User actors were already verified as members upstream; agents have no CRM
 * permission source until Task 9 wires the real AgentPermission into this slot.
 */
export const defaultPermissionProvider: PermissionProvider = async (actor) => actor.kind === "user";
