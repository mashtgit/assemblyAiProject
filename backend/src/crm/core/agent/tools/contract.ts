import type { ModuleAction, ModuleKey } from "../../services/authorization.js";

/** A JSON Schema property object; Task 4 fills in the concrete schema fields. */
export type JsonSchemaProperty = Record<string, unknown>;

/** Tool contract shared between template folders and the agent executor. */
export type CrmToolDefinition = {
  name: string;
  description: string;
  parameters: Record<string, JsonSchemaProperty>;
  required?: readonly string[];
  moduleKey: ModuleKey;
  action: ModuleAction;
  /** Resolved to a concrete runtime handler in Task 4. */
  handler: unknown;
};
