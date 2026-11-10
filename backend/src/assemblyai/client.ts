import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";

type LlmEntry = { base_url: string; model: string; api_key: string };

// Exact hosts of the AssemblyAI LLM Gateway (US + EU). Everything else is a
// custom OpenAI-compatible provider and uses Bearer auth.
const AAI_GATEWAY_HOSTS = new Set(["llm-gateway.assemblyai.com", "llm-gateway.eu.assemblyai.com"]);
function isAaiGateway(baseUrl: string): boolean {
  try {
    return AAI_GATEWAY_HOSTS.has(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

// Subset of the Fastify logger used for AAI diagnostics. `console` satisfies
// it too, so unit tests and scripts can pass a trivial logger or nothing.
export type AaiLogger = Pick<FastifyBaseLogger, "info" | "warn" | "error">;
export interface AaiClientOpts {
  log?: AaiLogger;
}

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

export const END_CALL_TOOL = {  type: "function" as const,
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

// Fail-fast probe: a stored agent whose `llm` cannot answer is mute when a call
// comes in — the greeting still plays (TTS-only) and the failure is otherwise
// silent. One tiny chat-completion call per create/update surfaces it as a loud
// publish error instead of a dead phone agent. Only the first entry is probed:
// the Voice Agent API accepts a single `llm` config today.
// The AAI LLM Gateway takes the raw key; custom providers (OpenRouter, OpenAI…)
// must be OpenAI-compatible, whose convention is `Authorization: Bearer <key>`.
export async function verifyGatewayLlmAccess(llm: LlmEntry[]): Promise<void> {
  const entry = llm[0];
  if (!entry) return;
  const gateway = isAaiGateway(entry.base_url);
  const auth = gateway ? entry.api_key : `Bearer ${entry.api_key}`;
  let res: Response;
  try {
    res = await fetch(`${entry.base_url.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: auth },
      body: JSON.stringify({
        model: entry.model,
        messages: [{ role: "user", content: "ok" }],
        max_tokens: 5,
      }),
      // user-controlled URL: never follow a redirect (SSRF into the private network)
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new Error(
      `${gateway ? "LLM Gateway" : "Custom LLM"} probe for model "${entry.model}" failed to reach ${entry.base_url}: ${String((err as Error)?.message ?? err)}`,
    );
  }
  if (res.ok) return;
  const txt = await res.text().catch(() => "");
  if (gateway) {
    throw new Error(
      `AssemblyAI account has no usable access to LLM Gateway model "${entry.model}" ` +
        `(probe ${res.status}: ${txt.slice(0, 200)}). ` +
        `Check the billing plan (Gateway is unavailable on free accounts), ` +
        `Data Controls opt-ins, and that the API key region matches ${entry.base_url}. ` +
        `The agent would otherwise be mute after its greeting.`,
    );
  }
  throw new Error(
    `Custom LLM probe for model "${entry.model}" failed against ${entry.base_url} ` +
      `(probe ${res.status}: ${txt.slice(0, 200)}). ` +
      `Check the provider API key, model id and base URL. ` +
      `The agent would otherwise be mute after its greeting.`,
  );
}

export async function createAssemblyAgent(
  config: Config,
  params: {
    name: string;
    systemPrompt: string;
    greeting: string;
    voice: string;
    llm: LlmEntry[];
    tools?: unknown[];
  },
  opts?: AaiClientOpts
): Promise<{ id: string; raw: unknown }> {
  if (!config.assemblyAiApiKey) throw new Error("ASSEMBLYAI_API_KEY missing");
  const log = opts?.log ?? console;
  if (params.llm?.length) await verifyGatewayLlmAccess(params.llm);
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
    log.warn(`[aai] POST /v1/agents -> ${res.status}: ${txt.slice(0, 300)}`);
    throw new Error(`AssemblyAI create agent failed ${res.status}: ${txt}`);
  }
  const data = (await res.json()) as { id: string };
  log.info(`[aai] POST /v1/agents -> ${res.status} id=${data.id}`);
  // verify-after-create: a 201 id that reads back 404 is a ghost — fail loudly
  // instead of storing an assemblyAgentId that AssemblyAI will never resolve.
  const verify = await aaiFetch(config.aaiEndpointHost, `/v1/agents/${data.id}`, config.assemblyAiApiKey, {
    method: "GET",
  });
  log.info(`[aai] GET /v1/agents/${data.id} -> ${verify.status} (verify-after-create)`);
  if (!verify.ok) {
    const txt = await verify.text();
    throw new Error(
      `AssemblyAI created id ${data.id} is not readable (verify GET ${verify.status}: ${txt.slice(0, 200)})`,
    );
  }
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
  }>,
  opts?: AaiClientOpts
): Promise<unknown> {
  if (!config.assemblyAiApiKey) throw new Error("ASSEMBLYAI_API_KEY missing");
  const log = opts?.log ?? console;
  if (params.llm !== undefined && params.llm.length) await verifyGatewayLlmAccess(params.llm);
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
    log.warn(`[aai] PUT /v1/agents/${agentId} -> ${res.status}: ${txt.slice(0, 300)}`);
    throw new Error(`AssemblyAI update agent failed ${res.status}: ${txt}`);
  }
  log.info(`[aai] PUT /v1/agents/${agentId} -> ${res.status}`);
  return res.json();
}

export function isAgentNotFound(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? "");
  return msg.includes("agent_not_found") || msg.includes("failed 404") || msg.includes(" 404");
}

export type EnsureDeps = {
  update: (config: Config, agentId: string, params: Partial<{
    name: string; systemPrompt: string; greeting: string; voice: string; llm: LlmEntry[]; tools?: unknown[];
  }>, opts?: AaiClientOpts) => Promise<unknown>;
  create: (config: Config, params: {
    name: string; systemPrompt: string; greeting: string; voice: string; llm: LlmEntry[]; tools?: unknown[];
  }, opts?: AaiClientOpts) => Promise<{ id: string; raw: unknown }>;
  get: (config: Config, agentId: string) => Promise<unknown>;
};

// Update the stored agent, self-healing a stale assemblyAgentId.
// GET-first: AAI PUT returns 2xx even for deleted agents (seen 2026-09-29 —
// snapshots were written for an id that GET/list 404d), so a PUT status alone
// can't prove the agent exists. Verify with GET before updating; on 404 create.
export async function ensureRemoteAgent(
  config: Config,
  assemblyAgentId: string | null,
  params: {
    name: string; systemPrompt: string; greeting: string; voice: string; llm: LlmEntry[]; tools?: unknown[];
  },
  deps: EnsureDeps = { update: updateAssemblyAgent, create: createAssemblyAgent, get: getAssemblyAgent },
  opts?: AaiClientOpts,
): Promise<{ id: string; recreated: boolean }> {
  if (!assemblyAgentId) {
    const { id } = await deps.create(config, params, opts);
    return { id, recreated: true };
  }
  try {
    await deps.get(config, assemblyAgentId);
  } catch (err) {
    if (!isAgentNotFound(err)) throw err;
    const { id } = await deps.create(config, params, opts);
    return { id, recreated: true };
  }
  const updateParams = { ...params };
  try {
    await deps.update(config, assemblyAgentId, updateParams, opts);
    return { id: assemblyAgentId, recreated: false };
  } catch (err) {
    if (!isAgentNotFound(err)) throw err;
  }
  // Update 404d after GET said it exists (transient?) — verify once more before recreating.
  try {
    await deps.get(config, assemblyAgentId);
    await deps.update(config, assemblyAgentId, updateParams, opts);
    return { id: assemblyAgentId, recreated: false };
  } catch (err) {
    if (!isAgentNotFound(err)) throw err;
    const { id } = await deps.create(config, params, opts);
    return { id, recreated: true };
  }
}

// Any DB edit on a published agent must sync the remote config —
// a field allowlist would silently miss future knobs (e.g. `name` was missed before).
// The sync PUT is idempotent, so syncing on local-only changes is just one cheap call.
export function remoteSyncNeeded(updates: Record<string, unknown>): boolean {
  return Object.keys(updates).length > 0;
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

// Boot snapshot: which agent ids does THIS key/host see right now?
// Read-only, best-effort — caller must never fail boot because of it.
export async function fetchLiveAgentIds(config: Config): Promise<Array<{ id: string; name: string }>> {
  if (!config.assemblyAiApiKey) return [];
  const res = await aaiFetch(config.aaiEndpointHost, "/v1/agents?limit=100", config.assemblyAiApiKey, {
    method: "GET",
  });
  if (!res.ok) throw new Error(`list agents ${res.status}`);
  const data = (await res.json()) as { agents?: Array<{ id: string; name: string }>; items?: Array<{ id: string; name: string }> };
  return (data.agents ?? data.items ?? []).map((a) => ({ id: a.id, name: a.name }));
}
