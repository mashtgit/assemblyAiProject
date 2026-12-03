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
