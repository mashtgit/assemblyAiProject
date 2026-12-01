import type { Config } from "../../config.js";
import { decrypt } from "../../utils/crypto.js";
import { isPublicHttpsUrl } from "../../utils/publicUrl.js";
import type { TtsProvider } from "../catalog.js";

export const DEFAULT_GATEWAY_MODEL = "gemini-3.6-flash";

export type ResolvedLlm = {
  base_url: string;
  model: string;
  api_key: string;
  is_gateway: boolean;
  fallbackModelIds: string[];
  circuitBreaker: boolean;
};

// Resolves the LLM an agent talks to: Gateway (platform key) or the tenant's
// OpenAI-compatible model (decrypted per call).
export function buildLlm(
  agent: {
    llmMode: string;
    llmGatewayModelId: string | null;
    externalLlmModelId: string | null;
    fallbackModelIds?: string[];
    circuitBreaker?: boolean;
  },
  external: { baseUrl: string; modelId: string; apiKeyEnc: string } | null,
  config: Config,
): ResolvedLlm | null {
  if (agent.llmMode === "gateway") {
    return {
      base_url: config.aaiLlmGatewayBaseUrl ?? "https://llm-gateway.assemblyai.com/v1",
      model: agent.llmGatewayModelId ?? DEFAULT_GATEWAY_MODEL,
      api_key: config.assemblyAiApiKey,
      is_gateway: true,
      fallbackModelIds: agent.fallbackModelIds ?? [],
      circuitBreaker: agent.circuitBreaker ?? false,
    };
  }
  if (agent.llmMode === "custom" && external && isPublicHttpsUrl(external.baseUrl)) {
    return {
      base_url: external.baseUrl,
      model: external.modelId,
      api_key: decrypt(external.apiKeyEnc, config.sessionSecret),
      is_gateway: false,
      fallbackModelIds: [],
      circuitBreaker: false,
    };
  }
  return null;
}

const KNOWN_PROVIDERS: readonly TtsProvider[] = ["assemblyai", "gemini", "grok", "cartesia"];

export function providerFor(ttsConfig: { provider: string } | null | undefined): TtsProvider {
  if (ttsConfig == null) return "assemblyai"; // null = platform default (assemblyai-tts-1)
  const p = ttsConfig.provider;
  if ((KNOWN_PROVIDERS as readonly string[]).includes(p)) return p as TtsProvider;
  throw new Error(`Unknown TTS provider: "${p}"`); // reject unknown, do not silently downgrade
}
