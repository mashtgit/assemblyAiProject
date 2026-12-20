import { listTemplates } from "../../../templates/index.js";
import type { CrmToolDefinition } from "./contract.js";
import { coreToolDefinitions } from "./core-tools.js";

/** Any composed tool name (core + every template's `agentTools`). */
export type CrmToolName = string;

function clone(def: CrmToolDefinition): CrmToolDefinition {
  return { ...def };
}

/**
 * The full composed tool set: the 11 core tools (in their existing order)
 * followed by each template's `agentTools`, then each template's
 * `extendAgentTools` patches applied in place (descriptionSuffix appended,
 * parameters shallow-merged, required union de-duplicated). Order preserves
 * the existing 14 names.
 */
export function listCrmTools(): CrmToolDefinition[] {
  const tools: CrmToolDefinition[] = [
    ...coreToolDefinitions.map(clone),
    ...listTemplates().flatMap((template) => (template.agentTools ?? []).map(clone)),
  ];
  for (const template of listTemplates()) {
    const patches = template.extendAgentTools;
    if (!patches) continue;
    for (const [name, patch] of Object.entries(patches)) {
      const tool = tools.find((candidate) => candidate.name === name);
      if (!tool) continue;
      if (patch.descriptionSuffix) tool.description += patch.descriptionSuffix;
      if (patch.parameters) tool.parameters = { ...tool.parameters, ...patch.parameters };
      if (patch.required) {
        tool.required = [...new Set([...(tool.required ?? []), ...patch.required])];
      }
    }
  }
  return tools;
}

export function getCrmTool(name: string): CrmToolDefinition | undefined {
  return listCrmTools().find((tool) => tool.name === name);
}

export function isCrmTool(name: string): name is CrmToolName {
  return listCrmTools().some((tool) => tool.name === name);
}
