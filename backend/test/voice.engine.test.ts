import { describe, expect, it } from "vitest";
import { agentVoiceEngine } from "../src/voice/engine.js";

describe("agentVoiceEngine", () => {
  it("uses the agent engine when the server allows byo", () => {
    expect(agentVoiceEngine({ voiceEngine: "byo" }, { voiceEngine: "byo" })).toBe("byo");
    expect(agentVoiceEngine({ voiceEngine: "byo" }, { voiceEngine: "legacy" })).toBe("legacy");
  });

  it("VOICE_ENGINE=legacy is a global rollback", () => {
    expect(agentVoiceEngine({ voiceEngine: "legacy" }, { voiceEngine: "byo" })).toBe("legacy");
  });

  it("missing agent is legacy (lookup then fails)", () => {
    expect(agentVoiceEngine({ voiceEngine: "byo" }, null)).toBe("legacy");
  });
});
