// Gemini TTS params — only fields the adapter passes to the provider.
// All values come from TtsConfig.params + resolved voice/language; read with
// defaults and validated per adapter. Supports both Vertex AI (service account)
// and legacy generativelanguage (API key). Per-pipeline key isolation: this
// pipeline reads only its own `GEMINI_PLATFORM_API`, never AssemblyAI keys.

import { DEFAULT_GEMINI_VOICE, isValidVoice, normalizeVoice } from "../../../catalog.js";
import type { TtsProviderParams } from "../../shared/contract.js";

export type GeminiServiceAccount = {
  client_email: string;
  private_key: string;
  project_id?: string;
};

/** Gemini TTS params read from `TtsConfig.params` (Json), validated by this adapter. */
export type GeminiTtsParams = {
  /** Service account credentials for Gemini Enterprise (Vertex AI) */
  credentials?: GeminiServiceAccount;
  /** Google Cloud project ID (required for Vertex AI; from SA JSON `project_id` otherwise) */
  projectId?: string;
  /** Bare API key for legacy generativelanguage API (used when no service account) */
  apiKey?: string;
  /** Model ID (e.g., "gemini-3.8-flash-tts"). Default: `opts.modelId`. */
  model?: string;
  /** Voice name (e.g., "Kore"). Default: "Kore". (Use `voiceConfig` to pass through raw.) */
  voice?: string;
  /** Vertex AI location: "global" | "us" | "eu". Defaults to "global". */
  location?: string;
  /** Base URL for legacy API. Defaults to generativelanguage.googleapis.com */
  baseUrl?: string;

  // --- Task 7 per-pipeline passthrough (validated; defaults preserve current output) ---
  /** Passed through to `generationConfig.speechConfig.voiceConfig`. Default: `{ voice }`. */
  voiceConfig?: unknown;
  /** Passed through to `generationConfig.speechConfig.languageCode`. */
  languageCode?: string;
  /** Passed through to `generationConfig.speechConfig.speechMetadata`. */
  speechMetadata?: unknown;
  /** `generationConfig.responseModalities`. Default: `["AUDIO"]`. */
  responseModalities?: string[];
  /** Audio output mimeType. `AUDIO_MULAW` (default) = G.711 μ-law 8 kHz mono; `true` ⇒ `AUDIO_MULAW`. */
  AUDIO_MULAW?: string | boolean;
  /**
   * Gemini key source for THIS pipeline only: service-account JSON string or bare API key.
   * Falls back to `credentials`/`projectId`/`apiKey`; NOT hardcoded; never reads AssemblyAI keys.
   */
  GEMINI_PLATFORM_API?: string;
  /** Alias for service-account JSON string (`config.geminiPlatformApiKeyJson`). */
  geminiPlatformApiKeyJson?: string;
  /** Alias for bare API key (`config.geminiPlatformApiKey`). */
  geminiPlatformApiKey?: string;
};

/** Default Gemini voice. */
export const DEFAULT_GEMINI_TTS_VOICE = DEFAULT_GEMINI_VOICE;
export const DEFAULT_GEMINI_LOCATION = "global";
export const DEFAULT_GEMINI_RESPONSE_MODALITIES = ["AUDIO"] as const;
export const DEFAULT_GEMINI_AUDIO_MIME = "AUDIO_MULAW";

/** Resolved, validated Gemini params. */
export type ResolvedGeminiParams = {
  model: string;
  voice: string;
  voiceConfig?: unknown;
  languageCode?: string;
  speechMetadata?: unknown;
  responseModalities: string[];
  audioMimeType: string;
  location: string;
  credentials?: GeminiServiceAccount;
  projectId?: string;
  apiKey?: string;
  baseUrl?: string;
};

/** Parse `GEMINI_PLATFORM_API`: service-account JSON string or bare API key (mirrors config.ts). */
export function parseGeminiPlatformApi(value: string): { credentials?: GeminiServiceAccount; projectId?: string; apiKey?: string } {
  const trimmed = value.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && parsed.client_email && parsed.private_key) {
      return {
        credentials: {
          client_email: String(parsed.client_email),
          private_key: String(parsed.private_key),
          ...(parsed.project_id ? { project_id: String(parsed.project_id) } : {}),
        },
        projectId: parsed.project_id ? String(parsed.project_id) : undefined,
      };
    }
    // JSON but not a service account → treat the raw string as a bare key (matches config.ts).
    return { apiKey: trimmed };
  } catch {
    return { apiKey: trimmed }; // not JSON → bare API key
  }
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

/**
 * Read `TtsConfig.params` for Gemini TTS with defaults; validate this adapter's
 * own params. `model` defaults to `opts.modelId`; `voice` defaults to "Kore";
 * `location` defaults to "global"; `responseModalities` defaults to `["AUDIO"]`;
 * `AUDIO_MULAW` defaults to `AUDIO_MULAW`. Invalid values throw; unknown extra
 * keys are ignored. Never reads AssemblyAI keys; other pipelines unaffected.
 */
export function parseGeminiParams(
  params: TtsProviderParams = {},
  defaults: { model?: string; voice?: string | null; location?: string; baseUrl?: string } = {},
): ResolvedGeminiParams {
  function reject(key: string, msg: string): never {
    throw new Error(`gemini-tts: invalid params.${key}: ${msg}`);
  }

  // model (default opts.modelId)
  let model = defaults.model ?? "";
  if (params.model !== undefined) {
    const rawModel = params.model;
    if (!isNonEmptyString(rawModel)) reject("model", "must be a non-empty string");
    model = rawModel.trim();
  }
  if (!model) throw new Error("gemini-tts: model is required (params.model or opts.modelId)");

  // voice (default "Kore"). voiceConfig passthrough takes precedence in the request shape.
  let voice = defaults.voice && isNonEmptyString(defaults.voice) ? defaults.voice : DEFAULT_GEMINI_TTS_VOICE;
  if (params.voice !== undefined) {
    const rawVoice = params.voice;
    if (!isNonEmptyString(rawVoice)) reject("voice", "must be a non-empty string");
    voice = rawVoice.trim();
  }
  if (!isValidVoice("gemini", voice)) {
    const normalized = normalizeVoice("gemini", voice);
    if (!normalized) reject("voice", `"${voice}" is not a known Gemini voice`);
    voice = normalized;
  }

  // voiceConfig passthrough (object).
  let voiceConfig: unknown;
  if (params.voiceConfig !== undefined) {
    if (typeof params.voiceConfig !== "object" || params.voiceConfig === null || Array.isArray(params.voiceConfig)) {
      reject("voiceConfig", "must be an object");
    }
    voiceConfig = params.voiceConfig;
  }

  // languageCode passthrough.
  let languageCode: string | undefined;
  if (params.languageCode !== undefined) {
    const rawLanguageCode = params.languageCode;
    if (!isNonEmptyString(rawLanguageCode)) reject("languageCode", "must be a non-empty string");
    languageCode = rawLanguageCode.trim();
  }

  // speechMetadata passthrough (any JSON).
  const speechMetadata = params.speechMetadata;

  // responseModalities: non-empty array of strings. Default ["AUDIO"].
  let responseModalities: string[] = [...DEFAULT_GEMINI_RESPONSE_MODALITIES];
  if (params.responseModalities !== undefined) {
    const rm = params.responseModalities;
    if (!Array.isArray(rm) || rm.length === 0 || !(rm as unknown[]).every((m) => isNonEmptyString(m))) {
      reject("responseModalities", "must be a non-empty array of strings");
    }
    responseModalities = (rm as unknown[]).map((m) => (m as string).trim());
  }

  // AUDIO_MULAW: audio output mimeType; default "AUDIO_MULAW"; true => "AUDIO_MULAW".
  let audioMimeType = DEFAULT_GEMINI_AUDIO_MIME;
  if (params.AUDIO_MULAW !== undefined) {
    const v = params.AUDIO_MULAW;
    if (v === true) audioMimeType = DEFAULT_GEMINI_AUDIO_MIME;
    else if (v === false) reject("AUDIO_MULAW", "must be a mimeType string or true");
    else if (isNonEmptyString(v)) audioMimeType = v.trim();
    else reject("AUDIO_MULAW", "must be a mimeType string or true");
  }

  // location (default "global")
  let location = defaults.location ?? DEFAULT_GEMINI_LOCATION;
  if (params.location !== undefined) {
    const rawLocation = params.location;
    if (!isNonEmptyString(rawLocation)) reject("location", "must be a non-empty string");
    location = rawLocation.trim();
  }

  // baseUrl (legacy)
  let baseUrl = defaults.baseUrl;
  if (params.baseUrl !== undefined) {
    const rawBaseUrl = params.baseUrl;
    if (!isNonEmptyString(rawBaseUrl)) reject("baseUrl", "must be a non-empty string");
    baseUrl = rawBaseUrl.trim();
  }

  // Per-pipeline key isolation: GEMINI_PLATFORM_API (this pipeline only) + explicit params.
  let credentials: GeminiServiceAccount | undefined;
  let projectId: string | undefined;
  let apiKey: string | undefined;

  const explicitCreds = params.credentials;
  if (explicitCreds !== undefined) {
    if (typeof explicitCreds !== "object" || explicitCreds === null
      || !isNonEmptyString((explicitCreds as GeminiServiceAccount).client_email)
      || !isNonEmptyString((explicitCreds as GeminiServiceAccount).private_key)) {
      reject("credentials", "must include non-empty client_email + private_key");
    }
    credentials = explicitCreds as GeminiServiceAccount;
  }
  if (params.projectId !== undefined) {
    const rawProjectId = params.projectId;
    if (!isNonEmptyString(rawProjectId)) reject("projectId", "must be a non-empty string");
    projectId = rawProjectId.trim();
  }
  if (params.apiKey !== undefined) {
    const rawApiKey = params.apiKey;
    if (!isNonEmptyString(rawApiKey)) reject("apiKey", "must be a non-empty string");
    apiKey = rawApiKey.trim();
  }

  // GEMINI_PLATFORM_API (SA JSON string or bare key). Aliases mirror config fields.
  const gpaRaw = params.GEMINI_PLATFORM_API ?? params.geminiPlatformApiKeyJson ?? undefined;
  const gpaBare = params.geminiPlatformApiKey ?? undefined;
  if (gpaRaw !== undefined && typeof gpaRaw !== "string") reject("GEMINI_PLATFORM_API", "must be a string");
  if (gpaBare !== undefined && typeof gpaBare !== "string") reject("geminiPlatformApiKey", "must be a string");
  if (typeof gpaRaw === "string" && gpaRaw.trim()) {
    const parsed = parseGeminiPlatformApi(gpaRaw);
    if (parsed.credentials) { credentials ??= parsed.credentials; }
    if (parsed.projectId) { projectId ??= parsed.projectId; }
    if (parsed.apiKey) { apiKey ??= parsed.apiKey; }
  }
  if (typeof gpaBare === "string" && gpaBare.trim()) { apiKey ??= gpaBare.trim(); }

  // SA project_id fallback.
  if (!projectId && credentials?.project_id) projectId = credentials.project_id;

  return {
    model,
    voice,
    ...(voiceConfig !== undefined ? { voiceConfig } : {}),
    ...(languageCode ? { languageCode } : {}),
    ...(speechMetadata !== undefined ? { speechMetadata } : {}),
    responseModalities,
    audioMimeType,
    location,
    ...(credentials ? { credentials } : {}),
    ...(projectId ? { projectId } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
}

/** Gemini key isolation: this pipeline's key material only; never AssemblyAI keys. */
export { parseGeminiPlatformApi as geminiPlatformApiFromString };
