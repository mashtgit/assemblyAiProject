import type { Config } from "../config.js";

type LlmEntry = { base_url: string; model: string; api_key: string };

async function aaiFetch(
  host: string,
  path: string,
  apiKey: string,
  init: RequestInit
): Promise<Response> {
  const url = `https://${host}${path}`;
  const headers: Record<string, string> = {
    authorization: apiKey,
    "content-type": "application/json",
    ...(init.headers as Record<string, string>),
  };
  return fetch(url, { ...init, headers });
}

export const END_CALL_TOOL = {
  type: "function" as const,
  name: "end_call",
  description: "End the phone call. Call this when the caller says goodbye or the conversation should end per system prompt instructions.",
  parameters: {
    type: "object" as const,
    properties: {
      reason: { type: "string", description: "Reason for ending call" },
    },
  },
  execution_mode: "interactive" as const,
  timeout_seconds: 30,
};

export async function createAssemblyAgent(
  config: Config,
  params: {
    name: string;
    systemPrompt: string;
    greeting: string;
    voice: string;
    llm: LlmEntry[];
    tools?: unknown[];
  }
): Promise<{ id: string; raw: unknown }> {
  if (!config.assemblyAiApiKey) throw new Error("ASSEMBLYAI_API_KEY missing");
  const body: Record<string, unknown> = {
    name: params.name,
    system_prompt: params.systemPrompt,
    voice: { voice_id: params.voice },
    greeting: params.greeting || undefined,
    llm: params.llm,
    tools: params.tools ?? [END_CALL_TOOL],
    input: { type: "audio", format: { encoding: "audio/pcmu", sample_rate: 8000 } },
    output: { type: "audio", format: { encoding: "audio/pcmu", sample_rate: 8000 } },
  };
  // telephony defaults: input/output pcmu is handled at WS session.update, not stored agent unless needed
  const res = await aaiFetch(config.aaiEndpointHost, "/v1/agents", config.assemblyAiApiKey, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`AssemblyAI create agent failed ${res.status}: ${txt}`);
  }
  const data = (await res.json()) as { id: string };
  return { id: data.id, raw: data };
}

export async function updateAssemblyAgent(
  config: Config,
  agentId: string,
  params: Partial<{
    name: string;
    systemPrompt: string;
    greeting: string;
    voice: string;
    llm: LlmEntry[];
    tools?: unknown[];
  }>
): Promise<unknown> {
  if (!config.assemblyAiApiKey) throw new Error("ASSEMBLYAI_API_KEY missing");
  const body: Record<string, unknown> = {};
  if (params.name !== undefined) body.name = params.name;
  if (params.systemPrompt !== undefined) body.system_prompt = params.systemPrompt;
  if (params.greeting !== undefined) body.greeting = params.greeting;
  if (params.voice !== undefined) body.voice = { voice_id: params.voice };
  if (params.llm !== undefined) body.llm = params.llm;
  if (params.tools !== undefined) body.tools = params.tools;

  const res = await aaiFetch(config.aaiEndpointHost, `/v1/agents/${agentId}`, config.assemblyAiApiKey, {
    method: "PUT",
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`AssemblyAI update agent failed ${res.status}: ${txt}`);
  }
  return res.json();
}

export async function deleteAssemblyAgent(config: Config, agentId: string): Promise<void> {
  if (!config.assemblyAiApiKey) throw new Error("ASSEMBLYAI_API_KEY missing");
  const res = await aaiFetch(config.aaiEndpointHost, `/v1/agents/${agentId}`, config.assemblyAiApiKey, {
    method: "DELETE",
  });
  if (res.status === 404) return; // already gone — treat as success
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`AssemblyAI delete agent failed ${res.status}: ${txt}`);
  }
}

export async function getAssemblyAgent(config: Config, agentId: string): Promise<unknown> {
  if (!config.assemblyAiApiKey) throw new Error("ASSEMBLYAI_API_KEY missing");
  const res = await aaiFetch(config.aaiEndpointHost, `/v1/agents/${agentId}`, config.assemblyAiApiKey, {
    method: "GET",
  });
  if (!res.ok) throw new Error(`get agent ${res.status}`);
  return res.json();
}

export async function listAssemblyVoices(config: Config): Promise<unknown> {
  if (!config.assemblyAiApiKey) throw new Error("ASSEMBLYAI_API_KEY missing");
  const res = await aaiFetch(config.aaiEndpointHost, "/v1/voices", config.assemblyAiApiKey, { method: "GET" });
  if (!res.ok) throw new Error(`voices ${res.status}`);
  return res.json();
}
