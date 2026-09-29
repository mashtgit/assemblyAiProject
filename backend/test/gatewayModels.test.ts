import { describe, expect, it } from "vitest";
import { GATEWAY_LLM_MODELS, isAllowedGatewayModelId } from "../src/assemblyai/gatewayModels.js";

describe("gateway LLM whitelist", () => {
  it("contains exactly 10 curated models", () => {
    expect(GATEWAY_LLM_MODELS).toHaveLength(10);
  });

  it("allows gemini-2.5-pro (Catherine case)", () => {
    expect(isAllowedGatewayModelId("gemini-2.5-pro")).toBe(true);
  });

  it("is case-sensitive: qwen3-32B ok, qwen3-32b rejected", () => {
    expect(isAllowedGatewayModelId("qwen3-32B")).toBe(true);
    expect(isAllowedGatewayModelId("qwen3-32b")).toBe(false);
  });

  it("rejects models without stream/tools support", () => {
    expect(isAllowedGatewayModelId("qwen3.5-4b-32k-fast")).toBe(false);
    expect(isAllowedGatewayModelId("gpt-oss-120b")).toBe(false);
    expect(isAllowedGatewayModelId("gpt-oss-20b")).toBe(false);
  });

  it("rejects unknown ids", () => {
    expect(isAllowedGatewayModelId("claude-sonnet-4")).toBe(false);
    expect(isAllowedGatewayModelId("")).toBe(false);
  });
});
