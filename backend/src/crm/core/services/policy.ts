import { prisma } from "../../../db/client.js";
import {
  defaultPermissionProvider,
  type Actor,
  type ModuleAction,
  type ModuleKey,
  type PermissionProvider,
} from "./authorization.js";
import type { BusinessContext } from "./tenant-scope.js";

export const DEFAULT_PLAN_KEY = "default";

export type ModuleDenyReason = "incompatible" | "not_in_plan" | "disabled" | "forbidden";
export type ModuleAccess =
  | { allowed: true; reason: "ok" }
  | { allowed: false; reason: ModuleDenyReason };

export class ModuleAccessDenied extends Error {
  readonly reason: ModuleDenyReason;
  constructor(reason: ModuleDenyReason) {
    super(`module access denied: ${reason}`);
    this.reason = reason;
    this.name = "ModuleAccessDenied";
  }
}

type Facts = {
  compatible: Set<string>;
  entitled: Set<string>;
  activated: Set<string>;
};

/** One load per request: industry compatibility, plan entitlement, business activation. */
async function loadFacts(ctx: BusinessContext): Promise<Facts | null> {
  const business = await prisma.business.findUnique({
    where: { id: ctx.businessId },
    select: {
      industry: true,
      planId: true,
      businessModules: { select: { moduleKey: true, enabled: true } },
      plan: { select: { modules: { select: { moduleKey: true } } } },
    },
  });
  if (!business) return null;
  const industryModules = await prisma.industryModule.findMany({
    where: { industryKey: business.industry },
    select: { moduleKey: true },
  });
  return {
    compatible: new Set(industryModules.map((m) => m.moduleKey)),
    entitled: new Set(
      business.planId && business.plan ? business.plan.modules.map((m) => m.moduleKey) : [],
    ),
    activated: new Set(business.businessModules.filter((m) => m.enabled).map((m) => m.moduleKey)),
  };
}

/** Fixed order: compatibility → plan → activation; null means "pass to the permission check". */
function decide(facts: Facts | null, moduleKey: ModuleKey): ModuleAccess | null {
  if (!facts || !facts.compatible.has(moduleKey)) return { allowed: false, reason: "incompatible" };
  if (!facts.entitled.has(moduleKey)) return { allowed: false, reason: "not_in_plan" };
  if (!facts.activated.has(moduleKey)) return { allowed: false, reason: "disabled" };
  return null;
}

async function evaluateOne(
  facts: Facts | null,
  ctx: BusinessContext,
  actor: Actor,
  moduleKey: ModuleKey,
  action: ModuleAction,
  permission: PermissionProvider,
): Promise<ModuleAccess> {
  const denied = decide(facts, moduleKey);
  if (denied) return denied;
  return (await permission(actor, ctx, moduleKey, action))
    ? { allowed: true, reason: "ok" }
    : { allowed: false, reason: "forbidden" };
}

/** Decides every requested module from one facts load — powers the nav endpoint. */
export async function evaluateModules(
  ctx: BusinessContext,
  actor: Actor,
  moduleKeys: readonly ModuleKey[],
  action: ModuleAction,
  permission: PermissionProvider = defaultPermissionProvider,
): Promise<Record<string, ModuleAccess>> {
  const facts = await loadFacts(ctx);
  const result: Record<string, ModuleAccess> = {};
  for (const moduleKey of moduleKeys) {
    result[moduleKey] = await evaluateOne(facts, ctx, actor, moduleKey, action, permission);
  }
  return result;
}

/** Asserting wrapper: throws ModuleAccessDenied(reason) instead of returning the decision. */
export async function requireModuleAccess(
  ctx: BusinessContext,
  actor: Actor,
  moduleKey: ModuleKey,
  action: ModuleAction,
  permission: PermissionProvider = defaultPermissionProvider,
): Promise<void> {
  const access = await evaluateOne(await loadFacts(ctx), ctx, actor, moduleKey, action, permission);
  if (!access.allowed) throw new ModuleAccessDenied(access.reason);
}

/** Route guard: null when the module is usable, else the route's 404 body. */
export async function moduleDenied(
  membership: BusinessContext,
  userId: string,
  moduleKey: ModuleKey,
  action: ModuleAction,
): Promise<{ error: string } | null> {
  try {
    await requireModuleAccess(membership, { kind: "user", id: userId }, moduleKey, action);
    return null;
  } catch (e) {
    if (e instanceof ModuleAccessDenied) return { error: `${moduleKey} module disabled` };
    throw e;
  }
}
