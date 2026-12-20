import type { Prisma } from "@prisma/client";
import type { ModuleAction, ModuleKey } from "../../services/authorization.js";
import type { ServiceError } from "../../services/service-result.js";

/** A JSON Schema property object (type/description/enum/…). */
export type JsonSchemaProperty = Record<string, unknown>;

/** Trusted runtime context built by the bridge, never from LLM args. */
export type AgentRuntimeContext = {
  agentId: string;
  businessId: string;
  callId: string;
  correlationId: string;
  principal: { kind: "agent"; id: string };
};

export type CrmToolResult = { ok: boolean; data?: unknown; error?: string; idempotent?: boolean };

/** Helpers handed to a tool handler; `withKey` runs the mutation idempotently. */
export type CrmToolHelpers = {
  withKey: (exec: (tx?: Prisma.TransactionClient) => Promise<CrmToolResult>) => Promise<CrmToolResult>;
};

export type CrmToolHandler = (
  ctx: AgentRuntimeContext,
  input: Record<string, unknown>,
  helpers: CrmToolHelpers,
) => Promise<CrmToolResult>;

export type CrmToolDefinition = {
  name: string;
  description: string;
  parameters: Record<string, JsonSchemaProperty>;
  required?: readonly string[];
  moduleKey: ModuleKey | null;
  action: ModuleAction;
  handler: CrmToolHandler;
};

export function deny(error: string): CrmToolResult {
  return { ok: false, error };
}

export function serviceDeny(error: ServiceError): CrmToolResult {
  return deny(error.code ?? error.error);
}

export function strOrNull(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function parseText(raw: unknown, maxLength: number): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value.length >= 1 && value.length <= maxLength ? value : null;
}
