import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const minimalEnv = {
  DATABASE_URL: "postgresql://x", SESSION_SECRET: "s", FRONTEND_URL: "https://app",
  GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "s", GOOGLE_REDIRECT_URI: "https://cb",
  PUBLIC_BASE_URL: "https://api",
};

describe("BYO-only config", () => {
  it("loads without VOICE_ENGINE or AAI_ENDPOINT_HOST", () => {
    const cfg = loadConfig(minimalEnv);
    expect(cfg).not.toHaveProperty("voiceEngine");
    expect(cfg).not.toHaveProperty("aaiEndpointHost");
    expect(cfg.assemblyAiApiKey).toBe("");
  });
});
