import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { encrypt } from "../src/utils/crypto.js";
import { buildLlm } from "../src/voice/llm/resolve.js";

const config = {
  sessionSecret: "test-secret-with-enough-length",
  assemblyAiApiKey: "aai-key",
  aaiLlmGatewayBaseUrl: "https://llm-gateway.assemblyai.com/v1",
} as Config;

describe("buildLlm custom URL safety", () => {
  it("rejects a stored private custom LLM URL", () => {
    expect(buildLlm(
      { llmMode: "custom", llmGatewayModelId: null, externalLlmModelId: "m1" },
      {
        baseUrl: "https://127.0.0.1/v1",
        modelId: "model",
        apiKeyEnc: encrypt("custom-key", config.sessionSecret),
      },
      config,
    )).toBeNull();
  });

  it("resolves a public custom LLM URL and decrypts its key", () => {
    expect(buildLlm(
      { llmMode: "custom", llmGatewayModelId: null, externalLlmModelId: "m1" },
      {
        baseUrl: "https://openrouter.ai/api/v1",
        modelId: "model",
        apiKeyEnc: encrypt("custom-key", config.sessionSecret),
      },
      config,
    )).toEqual({
      base_url: "https://openrouter.ai/api/v1",
      model: "model",
      api_key: "custom-key",
      is_gateway: false,
      fallbackModelIds: [],
      circuitBreaker: false,
    });
  });
});
