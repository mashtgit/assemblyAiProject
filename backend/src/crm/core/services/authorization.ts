import type { BusinessContext } from "./tenant-scope.js";
import type { ModuleKey } from "../settings/business-config.js";

export type { ModuleKey };

export type Actor = { kind: "user" | "agent"; id: string };
export type ModuleAction = "read" | "write";

export type PermissionProvider = (
  actor: Actor,
  ctx: BusinessContext,
  moduleKey: ModuleKey,
  action: ModuleAction,
) => Promise<boolean>;

/**
 * User actors were already verified as members upstream. Agent actors are
 * denied by this default; the Task 9 tool executor passes its own provider
 * backed by the exact-tool AgentPermission grant it already verified.
 */
export const defaultPermissionProvider: PermissionProvider = async (actor) => actor.kind === "user";
