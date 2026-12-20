import { listCrmTools } from "../../../crm/core/agent/tools/registry.js";

// OpenAI nested tool schema, used by the cascade LLM (Gateway or custom).
export const END_CALL_TOOL = {
  type: "function",
  function: {
    name: "end_call",
    description:
      "End the phone call. Call this when the caller says goodbye or the conversation should end per system prompt instructions.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Reason for ending the call" },
        message: { type: "string", description: "Optional goodbye to speak before hanging up" },
      },
    },
  },
} as const;

// CRM tools derived once from the composed definitions (core + templates).
// Names/descriptions/parameters mirror crm/core/agent/tools/registry.ts.
// Business scope is never an LLM argument — the trusted context supplies it.
export const CRM_TOOL_SCHEMAS = listCrmTools().map((definition) => ({
  type: "function",
  function: {
    name: definition.name,
    description: definition.description,
    parameters: {
      type: "object",
      properties: definition.parameters,
      ...(definition.required?.length ? { required: definition.required } : {}),
    },
  },
}));
