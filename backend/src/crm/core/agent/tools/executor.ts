import type { Prisma } from "@prisma/client";
import { prisma } from "../../../../db/client.js";
import { sanitize } from "../../services/activity.js";
import { IdempotencyConflictError, withIdempotency } from "../../services/idempotency.js";
import { ModuleAccessDenied, requireModuleAccess } from "../../services/policy.js";
import { deny, type AgentRuntimeContext, type CrmToolHelpers, type CrmToolResult } from "./contract.js";
import { getCrmTool, type CrmToolName } from "./registry.js";

export type { AgentRuntimeContext, CrmToolResult } from "./contract.js";

/**
 * Dedupe wrapper for mutating tools: with a key, the shared service runs at
 * most once per (principal, action, key, payload); a replay returns the
 * stored result with `idempotent: true`. Without a key the call is unchanged.
 * Identity/scope pre-checks stay outside and re-run against current state.
 */
async function withKey(
  ctx: AgentRuntimeContext,
  action: string,
  key: string | undefined,
  input: Record<string, unknown>,
  exec: (tx?: Prisma.TransactionClient) => Promise<CrmToolResult>,
): Promise<CrmToolResult> {
  if (!key) return exec();
  try {
    const { outcome, idempotent } = await withIdempotency(ctx, action, key, input, (tx) => exec(tx));
    return idempotent ? { ...outcome, idempotent: true } : outcome;
  } catch (e) {
    if (e instanceof IdempotencyConflictError) return deny("idempotency_conflict");
    throw e;
  }
}

/**
 * Executes one LLM-requested CRM tool under the trusted runtime context.
 * Order: known tool -> no foreign scope in the input -> agent active and bound
 * to this exact business -> AgentPermission grant for this tool -> module gate
 * (compatibility/plan/activation) -> same-business record checks -> shared
 * service. Every outcome is written to AgentToolExecution (best-effort).
 */
export async function executeCrmTool(
  ctx: AgentRuntimeContext,
  call: { tool: CrmToolName; input: Record<string, unknown>; idempotencyKey?: string },
): Promise<CrmToolResult> {
  const toolName = String(call.tool ?? "");
  const input: Record<string, unknown> =
    call.input && typeof call.input === "object" && !Array.isArray(call.input) ? call.input : {};

  let result: CrmToolResult;
  try {
    result = await dispatch(ctx, toolName, input, call.idempotencyKey);
  } catch {
    result = deny("error");
  }

  try {
    await prisma.agentToolExecution.create({
      data: {
        businessId: ctx.businessId,
        agentId: ctx.agentId,
        callId: ctx.callId || null,
        toolName,
        correlationId: ctx.correlationId,
        inputSummary: sanitize(input) as Prisma.InputJsonObject | undefined,
        resultSummary: result.ok
          ? (sanitize(
              result.data && typeof result.data === "object" && !Array.isArray(result.data)
                ? (result.data as Record<string, unknown>)
                : { value: result.data ?? null },
            ) as Prisma.InputJsonObject | undefined)
          : undefined,
        status: result.ok ? "ok" : result.error === "error" ? "error" : "denied",
        errorClass: result.ok ? null : result.error ?? "error",
      },
    });
  } catch {
    // best-effort audit: a logging failure must not break the tool result
  }
  return result;
}

async function dispatch(
  ctx: AgentRuntimeContext,
  toolName: string,
  input: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<CrmToolResult> {
  const definition = getCrmTool(toolName);
  if (!definition) return deny("unknown_tool");
  const tool = definition.name;

  if (input.businessId !== undefined && input.businessId !== ctx.businessId) {
    return deny("foreign_scope");
  }

  const agent = await prisma.agent.findUnique({ where: { id: ctx.agentId } });
  if (!agent || agent.status !== "active") return deny("agent_not_active");
  if (agent.businessId !== ctx.businessId) return deny("agent_not_bound");

  const grant = await prisma.agentPermission.findUnique({
    where: { agentId_action: { agentId: ctx.agentId, action: tool } },
  });
  if (!grant) return deny("not_granted");

  if (definition.moduleKey) {
    try {
      await requireModuleAccess(
        { businessId: ctx.businessId, userId: agent.userId, role: "agent" },
        ctx.principal,
        definition.moduleKey,
        definition.action,
        // The PermissionProvider slot has no tool name; the exact-tool grant
        // above is the permission, rechecked here for this tool only.
        async (actor) => {
          if (actor.kind !== "agent") return false;
          const row = await prisma.agentPermission.findUnique({
            where: { agentId_action: { agentId: actor.id, action: tool } },
          });
          return row !== null;
        },
      );
    } catch (e) {
      if (e instanceof ModuleAccessDenied) return deny(`module_denied:${e.reason}`);
      throw e;
    }
  }

  const helpers: CrmToolHelpers = {
    withKey: (exec) => withKey(ctx, tool, idempotencyKey, input, exec),
  };

  return definition.handler(ctx, input, helpers);
}
