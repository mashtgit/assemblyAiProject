import { prisma } from "../db/client.js";

// Bridge setup guard: only an active agent may start the cascade.
export function bridgeAgentUsable(agent: { status?: unknown } | null | undefined): boolean {
  return !!agent && agent.status === "active";
}

export async function loadBridgeAgent(agentId: string) {
  const agent = await prisma.agent.findUnique({
    where: { id: agentId },
    include: { ttsConfig: true, externalLlmModel: true, business: { select: { config: true } } },
  });
  if (!bridgeAgentUsable(agent)) return null;
  const config = agent!.business?.config;
  const timezone = config && typeof config === "object" && !Array.isArray(config)
    ? (config as { timezone?: unknown }).timezone
    : undefined;
  return { ...agent!, businessTimeZone: typeof timezone === "string" ? timezone : null };
}
