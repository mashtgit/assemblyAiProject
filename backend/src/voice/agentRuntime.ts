import { prisma } from "../db/client.js";

// Bridge setup guard: only an active agent may start the cascade.
export function bridgeAgentUsable(agent: { status?: unknown } | null | undefined): boolean {
  return !!agent && agent.status === "active";
}

export async function loadBridgeAgent(agentId: string) {
  const agent = await prisma.agent.findUnique({
    where: { id: agentId },
    include: { ttsConfig: true, externalLlmModel: true },
  });
  return bridgeAgentUsable(agent) ? agent : null;
}
