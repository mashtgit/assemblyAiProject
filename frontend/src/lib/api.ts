import type { User } from "../types";

// Базовый URL бэкенда. В dev — относительный (vite proxy /api → localhost:3000).
// В проде задаётся при сборке (CF Pages): VITE_API_URL=https://api.example.com
const API_BASE = import.meta.env.VITE_API_URL ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let code: string | undefined;
    let field: string | undefined;
    try {
      const body = await res.clone().json() as { error?: string; code?: string; field?: string; message?: string };
      if (body.error) msg += `: ${body.error}`;
      else if (body.message) msg += `: ${body.message}`;
      code = body.code;
      field = body.field;
    } catch {
      try { const t = await res.clone().text(); if (t) msg += `: ${t.slice(0, 200)}`; } catch {}
    }
    // ponytail: attach structured fields so callers can map to UI messages without re-parsing the human string.
    const err = new Error(msg) as Error & { code?: string; field?: string; httpStatus?: number };
    err.code = code;
    err.field = field;
    err.httpStatus = res.status;
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  me: () => request<{ user: User }>("/auth/me"),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  googleLoginUrl: () => `${API_BASE}/auth/google`,

  // Twilio
  getTwilioAccount: () => request<{ account: { accountSid: string; last4: string | null; label?: string | null } | null }>("/api/twilio-account"),
  saveTwilioAccount: (data: { accountSid: string; authToken: string; label?: string }) =>
    request<{ account: { accountSid: string; last4: string | null } }>("/api/twilio-account", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
  deleteTwilioAccount: () => request<{ ok: true }>("/api/twilio-account", { method: "DELETE" }),

  getPhoneNumbers: () => request<{ phoneNumbers: { id: string; phoneNumber: string; friendlyName: string | null; status: string; twilioSid: string | null; callerNameLookup: boolean; source?: string; saasNumberId?: string | null; account?: { accountSidMasked: string; last4: string | null; label: string | null } | null }[] }>("/api/phone-numbers"),
  addPhoneNumbers: (data: { phoneNumber: string; accountSid: string; authToken: string; label?: string; callerNameLookup?: boolean }) =>
    request<{ result: { id: string; phoneNumber: string; twilioSid: string; accountSidMasked: string; status: "ok" | "foreign_webhook" } }>("/api/phone-numbers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
  deletePhoneNumber: (id: string) => request<{ ok: true }>(`/api/phone-numbers/${id}`, { method: "DELETE" }),
  reconfigurePhoneNumber: (id: string) =>
    request<{ ok: true; twilioSid: string; voiceUrl: string; statusCallback: string; callerNameLookup: boolean }>(`/api/phone-numbers/${id}/reconfigure`, { method: "POST" }),
  overridePhoneNumber: (id: string) =>
    request<{ ok: true; twilioSid: string; voiceUrl: string; statusCallback: string; callerNameLookup: boolean }>(`/api/phone-numbers/${id}/override`, { method: "POST" }),
  updatePhoneNumber: (id: string, body: { callerNameLookup?: boolean; friendlyName?: string }) =>
    request<{ phoneNumber: { id: string; phoneNumber: string; callerNameLookup: boolean; friendlyName: string | null } }>(`/api/phone-numbers/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),

  // LLM models
  getLlmModels: () => request<{ models: { id: string; name: string; modelId: string; baseUrl: string; apiKeyLast4: string | null; hasKey: boolean }[] }>("/api/llm-models"),
  createLlmModel: (data: { name: string; modelId: string; baseUrl: string; apiKey: string }) =>
    request<{ model: { id: string; name: string } }>("/api/llm-models", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
  updateLlmModel: (id: string, data: Record<string, string>) =>
    request<{ model: unknown }>(`/api/llm-models/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
  deleteLlmModel: (id: string) => request<{ ok: true }>(`/api/llm-models/${id}`, { method: "DELETE" }),

  // AssemblyAI LLM Gateway whitelist (from DB, seeded)
  getGatewayModels: () => request<{ models: { modelId: string; name: string; creator: string; toolUse: boolean }[] }>("/api/llm-gateway-models"),

  // Agents
  getAgents: () => request<{ agents: Agent[] }>("/api/agents"),
  getAgent: (id: string) => request<{ agent: Agent & { publishedConfig?: unknown; publishedAt?: string } }>(`/api/agents/${id}`),
  createAgent: (data: Record<string, unknown>) =>
    request<{ agent: Agent; autoEnabled?: string[]; autoDisabled?: string[] }>("/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
  updateAgent: (id: string, data: Record<string, unknown>) =>
    request<{ agent: Agent; warning?: string; autoEnabled?: string[]; autoDisabled?: string[] }>(`/api/agents/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
  deleteAgent: (id: string) =>
    request<{ ok: true }>(`/api/agents/${id}`, { method: "DELETE" }),
  publishAgent: (id: string) =>
    request<{ agent: Agent; warnings?: string[] }>(`/api/agents/${id}/publish`, { method: "POST" }),
  // CRM tool grants for an agent (owner-only; deny-by-default, full replace).
  getAgentPermissions: (id: string) =>
    request<{ actions: string[] }>(`/api/agents/${id}/permissions`),
  updateAgentPermissions: (id: string, actions: string[]) =>
    request<{ actions: string[] }>(`/api/agents/${id}/permissions`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actions }),
    }),

  // Platform TTS registry (seed-only) + voice catalog
  getTtsConfigs: () => request<{ configs: TtsConfig[] }>("/api/tts-configs"),
  getTtsVoices: () =>
    request<{ voices: Record<TtsProvider, { id: string; name: string; gender: string }[]>; models: Record<TtsProvider, string[]>; aaiLanguages: string[] }>(
      "/api/tts-configs/voices",
    ),

  // Callmax number pool ("Main" scenario) + carrier forward codes
  getSaasNumbers: () =>
    request<{ pool: { id: string; phoneNumber: string; label: string | null; status: string; mine: boolean }[] }>("/api/saas-numbers"),
  assignSaasNumber: (id: string) =>
    request<{ phoneNumberId: string; reused: boolean }>(`/api/saas-numbers/${id}/assign`, { method: "POST" }),
  getCarrierCodes: () =>
    request<{ carriers: { carrier: string; codes: { code: string; kind: string }[]; instructions: string | null }[] }>("/api/carrier-codes"),

  getCalls: (direction?: "inbound" | "outbound", agentId?: string) => {
    const q = new URLSearchParams();
    if (direction) q.set("direction", direction);
    if (agentId) q.set("agentId", agentId);
    const qs = q.toString();
    return request<{ calls: CallRow[] }>(`/api/calls${qs ? `?${qs}` : ""}`);
  },

  getRecordingUrl: (id: string) => `${API_BASE}/api/calls/${encodeURIComponent(id)}/recording`,
  deleteRecording: (id: string) =>
    request<{ ok: true; alreadyDeleted?: boolean }>(`/api/calls/${encodeURIComponent(id)}/recording`, { method: "DELETE" }),
  deleteTranscript: (id: string) =>
    request<{ ok: true; alreadyDeleted?: boolean }>(`/api/calls/${encodeURIComponent(id)}/transcript`, { method: "DELETE" }),
  bulkDeleteCalls: (ids: string[]) =>
    request<{ deleted: number; ids: string[]; warnings: { id: string; step: string; message: string }[]; skipped: string[] }>(`/api/calls/bulk-delete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
};

// ponytail: minimal types for stage2
export type TtsProvider = "assemblyai" | "gemini" | "grok" | "cartesia";
export type TtsConfig = {
  id: string;
  type: string; // default | custom
  name: string;
  provider: TtsProvider;
  modelId: string;
  // provider-specific extras (Json); validated per adapter. Key material never exposed by /api/tts-configs reads.
  params?: Record<string, unknown> | null;
  allowCrossProviderFallback?: boolean;
  fallbackPipelineId?: string | null;
};

// Pipeline id keying per-pipeline voice in Agent.ttsVoices: TtsConfig.id | "default".
export type PipelineId = string;
export type TtsVoices = Record<PipelineId, string | null>;

export type Agent = {
  id: string;
  name: string;
  direction: string; // inbound | outbound
  clientNumber: string | null; // real number of the client ("Main" scenario)
  ttsVoices?: TtsVoices; // per-pipeline voice keyed by TtsConfig.id | "default"
  ttsConfigId: string | null;
  ttsConfig?: TtsConfig | null;
  languageCodes: string[];
  keyterms: string[];
  status: string;
  greeting: string;
  systemPrompt: string;
  llmMode: string;
  llmGatewayModelId: string | null;
  fallbackModelIds: string[];
  circuitBreaker: boolean;
  externalLlmModelId: string | null;
  defaultNumberId: string | null;
  reserveNumberId: string | null;
  maxConcurrentCalls: number;
  maxDurationSeconds: number;
  fallbackStrategy: string;
  callRecord: boolean;
  callTranscript: boolean;
  publishedConfig?: unknown;
  publishedAt?: string | null;
  defaultNumber?: { phoneNumber: string; saasNumberId?: string | null } | null;
  reserveNumber?: { phoneNumber: string } | null;
};

export type CallRow = {
  id: string;
  from: string;
  to: string;
  fromCountry: string | null;
  callerName: string | null;
  cost: string | null;
  costUnit: string | null;
  durationSeconds: number | null;
  transcriptText: string | null;
  twilioRecordingSid: string | null;
  timelineJson: TranscriptSegment[] | null;
  status: string;
  direction: string;
  createdAt: string;
  agent?: { name: string } | null;
};

// ponytail: mirrors backend TranscriptSegment (stored in Call.timelineJson); guard with isSegments before use.
export type TranscriptSegment = {
  speaker: "agent" | "customer" | null;
  channel: number | null;
  text: string;
  confidence: number | null;
  language: string | null;
  start: number | null;
  end: number | null;
};