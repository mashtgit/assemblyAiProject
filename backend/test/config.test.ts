import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const minimalEnv = {
  DATABASE_URL: "postgresql://x",
  SESSION_SECRET: "s",
  FRONTEND_URL: "https://app",
  GOOGLE_CLIENT_ID: "c",
  GOOGLE_CLIENT_SECRET: "s",
  GOOGLE_REDIRECT_URI: "https://cb",
  PUBLIC_BASE_URL: "https://api",
};

describe("loadConfig validation", () => {
  it("defaults: port 3000, ttl 604800, sttMode balanced", () => {
    const cfg = loadConfig(minimalEnv);
    expect(cfg.port).toBe(3000);
    expect(cfg.sessionTtlSeconds).toBe(604800);
    expect(cfg.aaiSttMode).toBe("balanced");
  });

  it("valid overrides: port, ttl, each stt mode", () => {
    const cfg = loadConfig({
      ...minimalEnv,
      PORT: "8080",
      SESSION_TTL_SECONDS: "3600",
      AAI_STT_MODE: "min_latency",
    });
    expect(cfg.port).toBe(8080);
    expect(cfg.sessionTtlSeconds).toBe(3600);
    expect(cfg.aaiSttMode).toBe("min_latency");

    const cfg2 = loadConfig({ ...minimalEnv, AAI_STT_MODE: "max_accuracy" });
    expect(cfg2.aaiSttMode).toBe("max_accuracy");

    const cfg3 = loadConfig({ ...minimalEnv, AAI_STT_MODE: "balanced" });
    expect(cfg3.aaiSttMode).toBe("balanced");
  });

  it.each(["", "abc", "NaN", "Infinity", "-1", "1.5", "65536"])(
    "rejects PORT %s",
    (v) => {
      expect(() => loadConfig({ ...minimalEnv, PORT: v })).toThrow(/PORT/);
    },
  );

  it.each(["", "abc", "NaN", "Infinity", "0", "-1", "1.5"])(
    "rejects SESSION_TTL_SECONDS %s",
    (v) => {
      expect(() => loadConfig({ ...minimalEnv, SESSION_TTL_SECONDS: v })).toThrow(
        /SESSION_TTL_SECONDS/,
      );
    },
  );

  it.each(["", "bogus", "BALANCED", "manual"])(
    "rejects AAI_STT_MODE %s",
    (v) => {
      expect(() => loadConfig({ ...minimalEnv, AAI_STT_MODE: v })).toThrow(
        /AAI_STT_MODE/,
      );
    },
  );
});
