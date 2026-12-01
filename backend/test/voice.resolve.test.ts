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


import { providerFor } from "../src/voice/llm/resolve.js";

describe("providerFor", () => {
  it("maps null/undefined to assemblyai default", () => {
    expect(providerFor(null)).toBe("assemblyai");
    expect(providerFor(undefined)).toBe("assemblyai");
  });

  it("maps known providers incl. stubs", () => {
    expect(providerFor({ provider: "assemblyai" })).toBe("assemblyai");
    expect(providerFor({ provider: "gemini" })).toBe("gemini");
    expect(providerFor({ provider: "grok" })).toBe("grok");
    expect(providerFor({ provider: "cartesia" })).toBe("cartesia");
  });

  it("rejects unknown providers instead of silently downgrading", () => {
    expect(() => providerFor({ provider: "openai" })).toThrow(/Unknown TTS provider/);
    expect(() => providerFor({ provider: "" })).toThrow(/Unknown TTS provider/);
  });
});
